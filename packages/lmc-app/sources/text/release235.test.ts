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
    ...Object.entries(table.lmc.specialists).filter(([key]) => key.startsWith('knowledge')),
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

it('ships 2.10.235 in the version and both changelogs, the English one free of CJK', () => {
    const read = (path: string) => readFileSync(resolve(__dirname, path), 'utf8');
    expect(read('../../app.config.js')).toContain('version: "2.10.235"');
    const [zh, english] = [read('../changelog/changelog.json'), read('../changelog/changelog.en.json')];
    for (const text of [zh, english]) {
        const log = JSON.parse(text);
        expect(log.latestTitle).toBe(log.entries[0].title);
        expect(log.latestTitle).toContain('2.10.235');
    }
    expect(english).not.toMatch(/[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/);
});
