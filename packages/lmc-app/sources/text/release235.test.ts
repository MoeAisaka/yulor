import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { en as fallback } from './_default';
import { de } from './translations/de';
import { en } from './translations/en';
import { es } from './translations/es';
import { fr } from './translations/fr';
import { ja } from './translations/ja';
import { ru } from './translations/ru';
import { zhHans } from './translations/zh-Hans';
import { zhHK } from './translations/zh-HK';
import { zhMO } from './translations/zh-MO';
import { zhSG } from './translations/zh-SG';
import { zhTW } from './translations/zh-TW';

const languages = { fallback, de, en, es, fr, ja, ru, zhHans, zhHK, zhMO, zhSG, zhTW } as Record<string, any>;
const PARAMS = { scheme: 'S1', name: 'N1', ink: 'I1', ground: 'G1', ratio: 'R1', value: 'V1', time: 'T1', count: 7, max: 365 };
const say = (value: unknown): string => (typeof value === 'function' ? value(PARAMS) : String(value));
const words = (table: any): Record<string, string> => Object.fromEntries([
    ...Object.entries(table.lmc.shellSkin),
    ...Object.entries(table.lmc.liaison).filter(([key]) => /^ooo|Ooo$|^errSensitive$/.test(key)),
    ...Object.entries(table.lmc.specialists).filter(([key]) => key.startsWith('knowledge') || key === 'reviewReturned' || key === 'notifyOwnerHint'),
].map(([key, value]) => [key, say(value)]));
const holes = (text: string) => Object.values(PARAMS).map(String).filter((value) => new RegExp(`(?<![0-9A-Za-z.])${value}(?![0-9])`).test(text));

describe('new words in every language', () => {
    const english = words(en);
    it('covers skins, the out-of-office proxy and specialist knowledge', () => expect(Object.keys(english).length).toBeGreaterThan(90));
    it.each(Object.keys(languages))('%s has them all, with the same values filled in', (name) => {
        const own = words(languages[name]);
        expect(Object.keys(own).sort()).toEqual(Object.keys(english).sort());
        for (const [key, text] of Object.entries(own)) {
            expect(text.trim(), key).not.toBe('');
            expect(holes(text), key).toEqual(holes(english[key]));
        }
    });
    it('says it in the language itself', () => {
        for (const name of ['de', 'es', 'fr', 'ja', 'ru', 'zhHans', 'zhHK', 'zhMO', 'zhSG', 'zhTW']) {
            const own = words(languages[name]);
            expect(Object.keys(english).filter((key) => /[a-z]{4,}.* .*[a-z]{4,}/i.test(english[key]) && own[key] === english[key]), name).toEqual([]);
        }
    });
});

it.each(Object.keys(languages))('%s explains specialist routing', name => {
    const groupHint = languages[name].dingtalk.bot.allowedGroupsHint;
    expect(groupHint).toContain('/staff');
    expect(groupHint).toContain('/new');
    expect(groupHint).toContain('/stop');
    expect(groupHint).toContain('20');
    const hint = languages[name].lmc.automation.specialistsHint;
    expect(hint).toMatch(/independent code reviews|unabhängige Code-Reviews|revues de code indépendantes|revisiones independientes|независимую проверку кода|独立したコードレビュー|跨模型独立代码审查|跨模型獨立程式碼審查/);
    if (name === 'fallback' || name === 'en') expect(hint).toContain('on-duty specialists first');
    else expect(hint).not.toBe(en.lmc.automation.specialistsHint);
});

it('keeps the latest release aligned with both changelogs and the English log free of CJK', () => {
    const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
    const version = read('../../app.config.js').match(/version: "([0-9.]+)"/)?.[1];
    expect(version).toBeTruthy();
    const [zh, english] = [read('../changelog/changelog.json'), read('../changelog/changelog.en.json')];
    for (const text of [zh, english]) {
        const log = JSON.parse(text);
        expect(log.latestTitle).toBe(log.entries[0].title);
        expect(log.latestTitle.startsWith(`Yulor ${version} `)).toBe(true);
    }
    expect(english).not.toMatch(/[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/);
});
