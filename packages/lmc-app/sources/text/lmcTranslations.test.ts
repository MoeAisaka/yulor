import { describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));

import { en as defaultEn } from './_default';
import { en } from './translations/en';
import { zhHans } from './translations/zh-Hans';
import { zhSG } from './translations/zh-SG';
import { zhTW } from './translations/zh-TW';
import { zhHK } from './translations/zh-HK';
import { zhMO } from './translations/zh-MO';
import { ja } from './translations/ja';
import { fr } from './translations/fr';
import { de } from './translations/de';
import { es } from './translations/es';
import { ru } from './translations/ru';
import { getCurrentLanguage, getDateLocale, SUPPORTED_LANGUAGES, SUPPORTED_LANGUAGE_CODES, t } from './index';
import { loadChangelogData } from '@/changelog/parser';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';

const CJK_RE = /[\u4e00-\u9fff]/;

function flattenLeaves(obj: Record<string, any>, prefix = ''): Map<string, string | ((...args: any[]) => string)> {
    const out = new Map<string, string | ((...args: any[]) => string)>();
    for (const [key, value] of Object.entries(obj)) {
        const path = prefix ? `${prefix}.${key}` : key;
        if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
            for (const [subKey, subVal] of flattenLeaves(value, path)) {
                out.set(subKey, subVal);
            }
        } else {
            out.set(path, value);
        }
    }
    return out;
}

const SAMPLE_ARGS: Record<string, unknown> = {
    duty: 'Checks the build',
    inserted: 3,
    updated: 2,
    kept: 1,
    unchanged: 8,
    archived: 1,
    blocked: 1,
    scheme: 'Dark',
    ink: 'Main text',
    ground: 'Sidebar',
    slots: 6,
    project: 'Atlas',
    count: 2,
    runs: 12,
    done: 10,
    channel: 'Yulor',
    humans: 5,
    specialists: 2,
    ratio: '0.40',
    requests: 12,
    active: 3,
    owner: 'Alice',
    share: '42%',
    tool: 'Bash',
    n: 2,
    minutes: 5,
    hours: 2,
    days: 3,
    seconds: 10,
    percent: 50,
    pct: 75,
    status: 500,
    index: 1,
    total: 10,
    shown: 5,
    scanned: 4,
    samples: 6,
    intervals: 4,
    excluded: 1,
    value: 12,
    open: true,
    name: 'Demo',
    previousName: 'LMC',
    title: 'Dialog',
    field: 'Name',
    reason: 'Invalid',
    service: 'Claude',
    version: '1.2.176',
    time: '12:00',
    created: '2026-10-01',
    expires: '2026-11-01',
    when: '2m ago',
    elapsed: '1m',
    goal: 'Build',
    command: 'ls',
    verb: 'read',
    target: 'README.md',
    question: 'Continue?',
    root: '/workspace',
    path: 'src/index.ts',
    engine: 'Codex',
    model: 'gpt-5',
    work: 'background task',
    who: 'Agent',
    machine: 'dev-host',
    error: 'timeout',
    host: 'dev-host',
    limit: '50 MB',
    id: 'acc-1',
    records: '12',
    sessions: 3,
    read: '1.2K',
    write: '0.4K',
    label: '10/31 12:00',
    tokens: '4.5K',
    day: '10/31',
    input: '1K',
    output: '2K',
    since: '2026-10-01',
    date: 'Oct 31',
    points: '1.50',
    ambiguous: '0.25',
    last: '12:00',
    period: 'Today',
    daily: '12 MB',
    amount: '3.2K',
    floor: '40',
    viewed: 2,
    current: 1,
    files: 3,
    size: '12 KB',
    remaining: '10',
    provider: 'Claude',
    account: 'demo',
    device: 'Mac',
    branch: 'main',
    base: 'main',
    from: 'MacMini',
    to: 'MacBook',
    slot: 'Slot A',
    step: 1,
    message: 'ok',
    width: 1280,
    height: 800,
    url: 'http://127.0.0.1:3000',
    login: 'alice',
    feature: 'Sync',
    enabled: 'true',
    max: 10,
    maxMb: 50,
    min: 1,
    code: 'ERR_01',
    note: 'Details',
    currentVersion: '1.2.175',
    requiredVersion: '1.2.176',
    used: 40,
    usage: '40%',
    kind: 'diff',
    duration: '3s',
    targets: '2 files',
    cmd: 'npm test',
    pattern: '*.ts',
    basename: 'index.ts',
    mode: 'auto',
    query: 'search',
    file: 'app.ts',
    staged: 1,
    unstaged: 2,
    fileName: 'app.ts',
    latency: '42',
    latencyMs: 42,
    alias: 'work-pc',
    peak: '256 MB',
    rx: '1.2 MB',
    tx: '2.4 MB',
    att: '512 KB',
    avg: 4.5,
    lastHour: 6,
    window: '14:00–15:00',
    ref: 'src/app.ts:12',
    hits: 7,
    matches: 7,
    symbol: 'handleSubmit',
    member: 'alice',
    members: 4,
    hour: '14:00',
    source: 'workstation-1',
    ssh: 1,
    gb: '15.0',
    score: 88,
    top: 5,
    axis: 'Purity',
    place: 1,
    delta: '12 pts',
    purity: '91%',
    business: 19,
    high: 15,
};

const ALL_CATALOGS = [
    ['en', en],
    ['zh-Hans', zhHans],
    ['zh-SG', zhSG],
    ['zh-TW', zhTW],
    ['zh-HK', zhHK],
    ['zh-MO', zhMO],
    ['ja', ja],
    ['fr', fr],
    ['de', de],
    ['es', es],
    ['ru', ru],
] as const;

describe('Yulor multi-language localization completeness (11 locales)', () => {
    it('maintains 100% key and value-kind parity across _default and all 11 shipped locales', () => {
        const defMap = flattenLeaves(defaultEn);
        const defKeys = [...defMap.keys()].sort();

        expect(SUPPORTED_LANGUAGE_CODES).toEqual([
            'en', 'zh-Hans', 'zh-SG', 'zh-TW', 'zh-HK', 'zh-MO', 'ja', 'fr', 'de', 'es', 'ru',
        ]);

        for (const [code, catalog] of ALL_CATALOGS) {
            const map = flattenLeaves(catalog as Record<string, any>);
            expect([...map.keys()].sort(), `${code} keys mismatch`).toEqual(defKeys);
            for (const [key, defVal] of defMap) {
                expect(typeof map.get(key), `${code} type mismatch at ${key}`).toBe(typeof defVal);
            }
        }
    });

    it('contains zero CJK characters across all non-CJK locales (en, fr, de, es, ru) and executes all functions cleanly in all 11 locales', () => {
        const nonCjk = new Set(['_default', 'en', 'fr', 'de', 'es', 'ru']);
        for (const [sourceName, catalog] of [['_default', defaultEn], ...ALL_CATALOGS] as const) {
            const leaves = flattenLeaves(catalog as Record<string, any>);
            const cjkOffenders: string[] = [];
            const runtimeOffenders: string[] = [];
            for (const [key, val] of leaves) {
                const rendered = typeof val === 'function' ? String(val(SAMPLE_ARGS)) : String(val);
                if (rendered.includes('undefined') && !key.includes('undefined')) {
                    runtimeOffenders.push(`${sourceName}:${key} -> ${rendered}`);
                }
                if (nonCjk.has(sourceName) && CJK_RE.test(rendered)) {
                    cjkOffenders.push(`${sourceName}:${key} -> ${rendered}`);
                }
            }
            expect(runtimeOffenders, `${sourceName} interpolation errors`).toEqual([]);
            expect(cjkOffenders, `${sourceName} CJK leaks`).toEqual([]);
        }
    });

    it('preserves authentic regional differentiation across Chinese variants', () => {
        expect(zhTW.settings.title).toBe('設定');
        expect(zhHK.settings.title).toBe('設定');
        expect(zhMO.settings.title).toBe('設定');
        expect(zhSG.settings.title).toBe('设定');
        expect(zhTW.lmc.usage.trafficFootnote).toContain('資料');
        expect(zhHK.lmc.usage.trafficFootnote).toContain('數據');
        expect(zhTW.settings.privacyPolicy).toContain('隱私');
        expect(zhHK.settings.privacyPolicy).toContain('私隱');
        expect(zhMO.settings.privacyPolicy).toContain('私隱');
    });

    it('registers accurate BCP-47 date locales for all 11 languages and uses English defaults', async () => {
        expect(SUPPORTED_LANGUAGES['zh-TW'].dateLocale).toBe('zh-TW');
        expect(SUPPORTED_LANGUAGES['zh-HK'].dateLocale).toBe('zh-HK');
        expect(SUPPORTED_LANGUAGES['zh-MO'].dateLocale).toBe('zh-MO');
        expect(SUPPORTED_LANGUAGES['zh-SG'].dateLocale).toBe('zh-SG');
        expect(SUPPORTED_LANGUAGES.ja.dateLocale).toBe('ja-JP');
        expect(SUPPORTED_LANGUAGES.fr.dateLocale).toBe('fr-FR');
        expect(SUPPORTED_LANGUAGES.de.dateLocale).toBe('de-DE');
        expect(SUPPORTED_LANGUAGES.es.dateLocale).toBe('es-ES');
        expect(SUPPORTED_LANGUAGES.ru.dateLocale).toBe('ru-RU');

        expect(getCurrentLanguage()).toBe('en');
        expect(getDateLocale()).toBe('en-US');
        expect(t('lmc.dialogs.usage')).toBe('Dashboard');

        const changelog = await loadChangelogData();
        expect(changelog.entries.length).toBeGreaterThan(0);
        for (const entry of changelog.entries) {
            expect(CJK_RE.test(entry.title)).toBe(false);
            expect(CJK_RE.test(entry.summary)).toBe(false);
            expect(CJK_RE.test(entry.markdown)).toBe(false);
        }

        expect(translateLmcServerMessage('操作失败', 'admin_required')).toBe('Administrator permission is required');
        expect(translateLmcServerMessage('账号或密码错误')).toBe('Incorrect username or password');
    });
});

it('distinguishes an explicit CLI quota opt-out from an absent executable in all catalogs', () => {
    for (const [code, table] of [['_default', defaultEn], ...ALL_CATALOGS] as const) {
        if (!code.startsWith('zh')) expect(table.machine.cliDisabled).not.toMatch(CJK_RE);
        expect(table.machine.cliDisabled.trim()).toBeTruthy();
        expect(table.machine.cliDisabled).not.toBe(table.machine.cliNotFound);
    }
});

it('provides reliability labels in all twelve dictionaries', () => {
    for (const [code, dict] of Object.entries({ defaultEn, en, ja, fr, de, es, ru, zhHans, zhSG, zhHK, zhMO, zhTW })) {
        const labels = dict.lmc.specialists;
        if (code === 'ja') {
            expect(labels.reliability7d).toContain('協働の信頼性');
            expect(labels.firstPassRate).toBe('初回成功率');
        }
        expect(labels.retentionHint).toContain('300');
        if (code === 'en' || code === 'defaultEn') expect(labels.retentionHint).toContain('every active run');
        expect(labels.retentionHint).toMatch(/7.*(?:retained runs|gespeicherten Läufen|tâches conservées|tareas conservadas|сохранённые запуски|保存されている実行履歴|留存记录|保留的執行記錄)/);
        if (code.startsWith('zh')) expect(labels.retentionHint).toMatch(/300.*(?:进行中|進行中).*全部保留/);
        for (const value of [labels.fallbackEngines, labels.fallbackHint, labels.retentionHint, labels.reliability7d, labels.completedOfTotal, labels.firstPassRate, labels.completionRate,
            labels.selfHealed, labels.salvaged, labels.avgDuration, labels.failureCategories, labels.failureTimeout,
            labels.failureOffline, labels.failureQuota, labels.failureAccess, labels.failureOther]) {
            expect(value.trim().length).toBeGreaterThan(0);
            if (!code.startsWith('zh') && code !== 'ja') expect(value).not.toMatch(CJK_RE);
        }
    }
});
