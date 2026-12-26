import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MarketplaceItemView } from '@/sync/apiMarketplace';
import {
    WIKI_ACTION_LABELS,
    WIKI_ARTICLES,
    WIKI_CATEGORIES,
    WIKI_OS_OPTIONS,
    arrangeWikiCategory,
    detectWikiOs,
    filterWikiArticles,
    groupWikiCapabilities,
    isWikiOsAware,
    resolveWikiArticle,
    resolveWikiKeys,
    resolveWikiPermissions,
    searchWikiArticles,
    type WikiArticle,
    type WikiCategory,
    type WikiOs,
} from './wikiCatalog';
import { getYulorTierCopy } from '@/utils/lmc/yulorTierCopy';

const account = (patch: object = {}) => resolveWikiPermissions({ loaded: true, accountId: 'acc', role: 'member', isAdmin: false, ...patch });
const visible = (permissions: ReturnType<typeof account>) => filterWikiArticles(WIKI_ARTICLES, permissions).map((article) => article.id);
const governance = (permissions: ReturnType<typeof account>) => filterWikiArticles(WIKI_ARTICLES, permissions).filter((article) => article.category === 'governance').map((article) => article.id);
const CO_ADMIN = ['marketplace-policy', 'team-usage', 'feedback-triage'];
const ADMIN = ['members', 'pools', 'hosts', 'community-switches'];

describe('who the guide is for', () => {
    it('resolves the role, and falls back to the least one', () => {
        expect(account()).toEqual({ role: 'member', multiAccount: true, engines: null });
        expect(account({ role: 'co_admin' }).role).toBe('co_admin');
        expect(account({ role: 'admin' }).role).toBe('admin');
        expect(account({ role: null, isAdmin: true }).role).toBe('admin');
        for (const role of [null, undefined, 'something-new']) expect(account({ role }).role).toBe('member');
        expect(account({ accountId: null, role: null })).toMatchObject({ role: 'owner', multiAccount: false });
        expect(account({ loaded: false, role: 'admin', isAdmin: true })).toEqual({ role: 'member', multiAccount: false, engines: null });
    });

    it('shows members no administration at all', () => {
        expect(governance(account())).toEqual([]);
        expect(governance(account({ loaded: false, role: 'admin' }))).toEqual([]);
        expect(visible(account())).toEqual(expect.arrayContaining(['new-session', 'autopilot', 'marketplace', 'leaderboard', 'feedback', 'shared-sessions']));
    });

    it('shows co-admins their part, and admins everything', () => {
        expect(governance(account({ role: 'co_admin' }))).toEqual(CO_ADMIN);
        expect(governance(account({ role: 'admin' }))).toEqual([...CO_ADMIN, ...ADMIN]);
        expect(visible(account({ role: 'admin' }))).toHaveLength(WIKI_ARTICLES.length);
    });

    it('leaves out what needs other accounts on a workbench without them', () => {
        const owner = account({ accountId: null, role: null });
        expect(governance(owner)).toEqual(['marketplace-policy', 'hosts']);
        expect(filterWikiArticles(WIKI_ARTICLES, owner).filter((article) => article.category === 'team').map((article) => article.id)).toEqual(['changelog']);
    });

    it('explains colleague liaison and the cross-team search only where there are colleagues', () => {
        for (const id of ['team-liaison', 'executive-intelligence']) {
            expect(visible(account()), id).toContain(id);
            expect(visible(account({ accountId: null, role: null })), id).not.toContain(id);
        }
    });

    it('mentions shared knowledge with the Reading Room', () => {
        const { tips } = WIKI_ARTICLES.find(({ id }) => id === 'reading-room')!;
        expect([tips!.zh.join('').includes('知识结晶'), tips!.en.join('').includes('Knowledge section')]).toEqual([true, true]);
    });

    it('explains digital specialists to everyone, with their triggers, limits and approvals', () => {
        for (const who of [account(), account({ accountId: null, role: null })]) expect(visible(who)).toContain('digital-specialists');
        const article = WIKI_ARTICLES.find(({ id }) => id === 'digital-specialists')!;
        const zh = [...article.steps.zh, ...article.tips!.zh].join('');
        for (const word of ['人工派单', '定时巡检', '事件触发', '允许使用的能力', '批准继续', '拒绝中止']) expect(zh).toContain(word);
    });

    it('hides an article about an engine the member may not use, and unknown audiences', () => {
        const codex = { ...WIKI_ARTICLES[0], id: 'x', requiresEngine: 'codex' } as WikiArticle;
        const ids = (patch: object) => filterWikiArticles([codex], account(patch)).length;
        expect([ids({ allowedEngines: ['claude'] }), ids({ allowedEngines: ['codex'] }), ids({}), ids({ role: 'admin', allowedEngines: ['claude'] })]).toEqual([0, 1, 1, 1]);
        expect(filterWikiArticles([{ ...codex, audience: 'later' as any }], account({ role: 'admin' }))).toEqual([]);
    });
});

describe('the catalog', () => {
    it('is complete in both languages', () => {
        expect(new Set(WIKI_ARTICLES.map((article) => article.id)).size).toBe(WIKI_ARTICLES.length);
        for (const { key } of WIKI_CATEGORIES) expect(WIKI_ARTICLES.some((article) => article.category === key), key).toBe(true);
        for (const article of WIKI_ARTICLES) {
            expect(article.steps.zh.length, article.id).toBeGreaterThan(1);
            expect(article.steps.en, article.id).toHaveLength(article.steps.zh.length);
            expect(article.tips?.en.length, article.id).toBe(article.tips?.zh.length);
            const english = [article.title.en, article.summary.en, ...article.steps.en, ...(article.tips?.en ?? [])];
            const chinese = [article.title.zh, article.summary.zh, ...article.steps.zh, ...(article.tips?.zh ?? [])];
            for (const text of english) expect(text, article.id).not.toMatch(/[\u3000-\u9fff\uff00-\uffef]/);
            for (const text of [...english, ...chinese]) {
                expect(text.trim(), article.id).not.toBe('');
                // Backticks mark keys and commands, so they have to come in pairs.
                expect((text.match(/`/g) ?? []).length % 2, text).toBe(0);
            }
            if (article.action) expect(WIKI_ACTION_LABELS[article.action], article.id).toBeDefined();
        }
    });

    it('covers every system in both languages, with text that differs between them', () => {
        for (const article of WIKI_ARTICLES) {
            for (const part of [article.desktopTips, ...Object.values(article.byOs ?? {}).flatMap((own) => [own.steps, own.tips])]) {
                if (!part) continue;
                expect(part.en, article.id).toHaveLength(part.zh.length);
                for (const text of part.en) expect(text, article.id).not.toMatch(/[\u3000-\u9fff\uff00-\uffef]/);
                for (const text of [...part.en, ...part.zh]) expect((text.match(/`/g) ?? []).length % 2, text).toBe(0);
            }
            if (article.byOs) expect(new Set(Object.values(article.byOs).map((own) => own.steps.zh.join())).size, article.id).toBe(3);
        }
    });

    it('offers no button that the reader’s role cannot use', () => {
        const actions = (patch: object) => new Set(filterWikiArticles(WIKI_ARTICLES, account(patch)).map((article) => article.action));
        for (const action of ['usage', 'members', 'devices'] as const) expect(actions({}).has(action), action).toBe(false);
        for (const action of ['members', 'devices'] as const) expect(actions({ role: 'co_admin' }).has(action), action).toBe(false);
        expect(actions({ accountId: null }).has('leaderboard')).toBe(false);
    });
});

describe('search', () => {
    const find = (query: string, zh: boolean, patch: object = { role: 'admin' }) => searchWikiArticles(filterWikiArticles(WIKI_ARTICLES, account(patch)), query, zh).map((article) => article.id);

    it('finds words anywhere, titles first, in the language shown', () => {
        expect(find(' /AUTOPILOT ', true)[0]).toBe('autopilot');
        expect(find('天梯榜', true)[0]).toBe('leaderboard');
        expect(find('cron', false)).toContain('routines');
        expect(find('leaderboard', true)).toEqual([]);
        expect(find('feedback', false).slice(0, 3).sort()).toEqual(['community-plaza', 'feedback', 'feedback-triage']);
        expect(find('日常交流', true)[0]).toBe('community-plaza');
        expect(find('zzzz', false)).toEqual([]);
        expect(find('  ', true)).toHaveLength(WIKI_ARTICLES.length);
    });

    it('needs every word, and never reaches past the reader’s role', () => {
        expect(find('iphone safari', false)).toEqual(['push']);
        expect(find('算力池', true)).toContain('pools');
        expect(find('算力池', true, {})).toEqual([]);
    });
});

describe('my capabilities', () => {
    const item = (id: string, patch: object = {}) => ({ id, kind: 'mcp', scope: 'builtin', policy: 'optional', enabled: false, locked: false, ...patch }) as unknown as MarketplaceItemView;

    it('separates what is on from what can be turned on', () => {
        const [mcp, skill, , context] = groupWikiCapabilities([
            item('on', { enabled: true, locked: true, policy: 'required' }), item('off'), item('needs-grant', { locked: true }),
            item('disabled', { policy: 'disabled', enabled: true }), item('others', { audienceMatched: false, enabled: true }),
            item('shared', { scope: 'community' }), item('shared-on', { scope: 'community', enabled: true }), item('style', { kind: 'context', enabled: true }),
        ]);
        expect(mcp.enabled.map(({ id }) => id)).toEqual(['on', 'shared-on']);
        expect(mcp.available.map(({ id }) => id)).toEqual(['off']);
        expect([skill.enabled, skill.available]).toEqual([[], []]);
        expect(context.enabled.map(({ id }) => id)).toEqual(['style']);
    });
});

const byId = (id: string) => WIKI_ARTICLES.find((article) => article.id === id)!;
const read = (id: string, os: WikiOs, zh = true, phone = false) => { const { steps, tips } = resolveWikiArticle(byId(id), { zh, os, phone }); return [...steps, ...tips].join('\n'); };

describe('the first article', () => {
    it('is about binding a PC, in the words of the editions themselves', () => {
        const [first] = arrangeWikiCategory(WIKI_ARTICLES, 'quickstart', false).main;
        expect(first.id).toBe('capability-tier');
        for (const [zh, copy] of [[true, getYulorTierCopy('zh-Hans')], [false, getYulorTierCopy('en')]] as const) {
            const text = zh ? first.summary.zh : first.summary.en;
            for (const tier of ['basic', 'plus', 'pro'] as const) expect(text).toContain(copy.tiers[tier].badge);
        }
        for (const bullet of getYulorTierCopy('zh-Hans').tiers.pro.bullets) expect(first.steps.zh[0]).toContain(bullet);
        // The other article is for afterwards, so neither repeats the other.
        expect(byId('personal-computer').title.zh).toContain('管理');
        expect(read('personal-computer', 'macos')).not.toMatch(/PowerShell|远程登录|sshd/);
    });
});

describe('the reader’s system', () => {
    const agent = (os: string) => `Mozilla/5.0 (${os}) AppleWebKit/537.36 Chrome/140.0 Safari/537.36`;

    it('is recognised on computers, and left open elsewhere', () => {
        expect(detectWikiOs({ userAgentData: { platform: 'macOS' }, userAgent: agent('Macintosh') })).toBe('macos');
        expect(detectWikiOs({ userAgent: agent('Macintosh; Intel Mac OS X 10_15_7'), platform: 'MacIntel', maxTouchPoints: 0 })).toBe('macos');
        expect(detectWikiOs({ userAgentData: { platform: 'Windows' } })).toBe('windows');
        expect(detectWikiOs({ userAgent: agent('Windows NT 10.0; Win64; x64'), platform: 'Win32' })).toBe('windows');
        expect(detectWikiOs({ userAgent: agent('X11; Linux x86_64'), platform: 'Linux x86_64' })).toBe('linux');
        expect(detectWikiOs({ userAgent: agent('X11; Linux x86_64') })).toBe('linux');
        expect(detectWikiOs({ userAgent: agent('Linux; Android 16; Pixel'), platform: 'Linux armv8l' })).toBeNull();
        expect(detectWikiOs({ userAgent: agent('iPhone; CPU iPhone OS 19_0 like Mac OS X'), platform: 'iPhone' })).toBeNull();
        expect(detectWikiOs({ userAgent: agent('Macintosh; Intel Mac OS X 10_15_7'), platform: 'MacIntel', maxTouchPoints: 5 })).toBeNull();
        for (const nav of [undefined, {}, { platform: 'PlayStation' }]) expect(detectWikiOs(nav)).toBeNull();
        expect(WIKI_OS_OPTIONS.map(({ label }) => label)).toEqual(['macOS', 'Windows', 'Linux']);
    });

    it('decides which keys are shown', () => {
        expect(resolveWikiKeys('`Mod+P` `Mod+Shift+F` `Mod+Alt+K`', 'macos')).toBe('`⌘P` `⇧⌘F` `⌥⌘K`');
        for (const os of ['windows', 'linux'] as const) expect(resolveWikiKeys('`Mod+P` `Mod+Shift+F` `Mod+Alt+K`', os)).toBe('`Ctrl+P` `Ctrl+Shift+F` `Ctrl+Alt+K`');
        for (const zh of [true, false]) for (const id of ['shortcuts', 'files-review']) {
            expect(read(id, 'macos', zh)).toContain('⇧⌘F');
            expect(read(id, 'macos', zh)).not.toMatch(/Ctrl|Cmd/);
            expect(read(id, 'windows', zh)).toContain('Ctrl+Shift+F');
            expect(read(id, 'linux', zh)).not.toMatch(/⌘|⌥|⇧/);
        }
        for (const article of WIKI_ARTICLES) for (const { value } of WIKI_OS_OPTIONS) expect(read(article.id, value) + read(article.id, value, false), article.id).not.toMatch(/Mod\+|Cmd/);
    });

    it('decides the steps for binding a PC and for checking a host', () => {
        expect(read('capability-tier', 'macos')).toMatch(/远程登录[\s\S]*终端[\s\S]*辅助功能[\s\S]*\/Users\/you\/projects/);
        expect(read('capability-tier', 'windows')).toMatch(/PowerShell[\s\S]*管理员[\s\S]*OpenSSH[\s\S]*C:\\Users\\you\\projects/);
        expect(read('capability-tier', 'linux')).toMatch(/sshd[\s\S]*systemd[\s\S]*xdotool[\s\S]*\/home\/you\/projects/);
        for (const { value } of WIKI_OS_OPTIONS) expect(read('capability-tier', value, false)).toContain('Yulor Companion');
        expect(read('hosts', 'macos')).toContain('launchd');
        expect(read('hosts', 'windows', false)).toContain('scheduled task');
        expect(read('hosts', 'linux')).toContain('systemd');
        for (const word of ['Safari', 'Chrome', 'macOS', 'Windows', 'Linux']) expect(read('push', 'macos')).toContain(word);
    });

    it('is only asked for where it matters, and never limits the search', () => {
        expect(WIKI_ARTICLES.filter((article) => isWikiOsAware(article, false)).map(({ id }) => id)).toEqual(['capability-tier', 'files-review', 'shortcuts', 'hosts']);
        expect(isWikiOsAware(byId('files-review'), true)).toBe(false);
        for (const query of ['systemctl', 'launchctl', 'powershell', 'ctrl+p']) expect(searchWikiArticles(WIKI_ARTICLES, query, false), query).not.toHaveLength(0);
    });
});

describe('on a phone', () => {
    const layout = (category: WikiCategory, phone: boolean, articles: readonly WikiArticle[] = WIKI_ARTICLES) => {
        const { first, main, folded } = arrangeWikiCategory(articles, category, phone);
        return [first, main, folded].map((part) => part.map(({ id }) => id));
    };

    it('opens with what a phone is good for, and folds what needs a computer', () => {
        expect(layout('quickstart', true)).toEqual([
            ['push', 'review-queue', 'autopilot'],
            ['new-session', 'projects', 'prompt-assistant', 'search-copy', 'dingtalk-forward', 'resource-hub', 'resource-center', 'files-review'],
            ['capability-tier', 'shortcuts'],
        ]);
        expect(layout('devices', true)).toEqual([['push'], ['marketplace', 'memory', 'notification-hub'], ['personal-computer']]);
        expect(layout('autonomy', true)[0]).toEqual(['review-queue', 'autopilot']);
    });

    it('loses no article, and leaves a computer’s order alone', () => {
        for (const { key } of WIKI_CATEGORIES) {
            const own = WIKI_ARTICLES.filter((article) => article.category === key).map(({ id }) => id);
            expect(layout(key, false)).toEqual([[], own, []]);
            expect(layout(key, true).flat()).toEqual(expect.arrayContaining(own));
        }
    });

    it('still follows the reader’s role', () => {
        expect(layout('governance', true, filterWikiArticles(WIKI_ARTICLES, account()))).toEqual([[], [], []]);
    });

    it('leaves out keyboard tips', () => {
        expect(read('new-session', 'macos')).toContain('Shift+Tab');
        expect(read('new-session', 'macos', true, true)).not.toContain('Shift+Tab');
    });
});

function readWebpDimensions(buf: Buffer): { width: number; height: number } {
    const fourCC = buf.toString('ascii', 12, 16);
    if (fourCC === 'VP8X') {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width, height };
    }
    if (fourCC === 'VP8 ') {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        return { width, height };
    }
    if (fourCC === 'VP8L') {
        const bits = buf.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return { width, height };
    }
    throw new Error(`Unsupported WebP chunk: ${fourCC}`);
}

describe('pictures', () => {
    const root = resolve(__dirname, '../../..');
    const map = readFileSync(resolve(__dirname, 'wikiShots.ts'), 'utf8');
    const ids = [...map.matchAll(/^    '?([a-z-]+)'?: \{$/gm)].map(([, id]) => id);

    it('exist for six articles, in both themes, and stay crisp and compact', () => {
        expect(ids).toEqual(['capability-tier', 'new-session', 'projects', 'autopilot', 'marketplace-policy', 'team-usage']);
        const files = ids.flatMap((id) => ['light', 'dark'].map((theme) => `${id}-${theme}.webp`));
        for (const id of ids) expect(byId(id), id).toBeDefined();
        for (const file of files) {
            expect(map).toContain(`assets/images/wiki/${file}`);
            const webp = readFileSync(resolve(root, 'assets/images/wiki', file));
            const { width, height } = readWebpDimensions(webp);
            expect(width / height, file).toBeCloseTo(1.6, 2);
            expect(width, file).toBeGreaterThanOrEqual(1400);
        }
        expect(readdirSync(resolve(root, 'assets/images/wiki')).sort()).toEqual([...files].sort());
        expect(files.reduce((sum, file) => sum + statSync(resolve(root, 'assets/images/wiki', file)).size, 0)).toBeLessThan(950 * 1024);
        expect(existsSync(resolve(root, 'scripts/captureWikiShots.mjs'))).toBe(true);
    });

    it('only load with the guide', () => {
        for (const file of ['WikiDialog.tsx', 'wikiCatalog.ts']) expect(readFileSync(resolve(__dirname, file), 'utf8')).not.toContain('wikiShots');
    });
});

describe('my capabilities section', () => {
    it('puts the way to the Marketplace above the list', () => {
        const source = readFileSync(resolve(__dirname, 'WikiPanel.tsx'), 'utf8');
        const section = source.slice(source.indexOf('testID="wiki-capabilities"'), source.indexOf('export function WikiPanel'));
        expect(section.indexOf('wiki-open-marketplace')).toBeGreaterThan(0);
        expect(section.indexOf('wiki-open-marketplace')).toBeLessThan(section.indexOf('groups.map'));
    });
});
