import { describe, expect, it } from 'vitest';
import zhData from './changelog.json';
import enData from './changelog.en.json';
import { parseChangelogEntry, type ParsedChangelogEntry } from './formatEntry';
import { formatChangelogEntryForMember, isInternalChangelogText, sanitizeMemberText } from './memberView';
import type { ChangelogEntry } from './types';

const zhEntries = (zhData as { entries: ChangelogEntry[] }).entries;
const enEntries = (enData as { entries: ChangelogEntry[] }).entries;
const find = (entries: ChangelogEntry[], version: string) => {
    const raw = entries.find(e => parseChangelogEntry(e).version === version);
    if (!raw) throw new Error(`missing ${version}`);
    return parseChangelogEntry(raw);
};
const textOf = (e: ParsedChangelogEntry) => [
    e.headline, e.lead,
    ...e.items.flatMap(i => [i.title ?? '', i.body, ...i.subItems.flatMap(s => [s.title ?? '', s.body])]),
].join('\n');

const LEAKS = [/\.tsx?\b/, /\.mjs\b/, /\.prisma\b/, /sharedAccountPolicyProxy/, /nmemReadOnlyFirewall/, /workerOnly/, /AES-256-GCM/, /exact-v1/, /Prisma/, /Agent\s+\d+\.\d+/, /\/v1\.0\//, /127\.0\.0\.1/];

describe('changelog version titles', () => {
    it('extracts the app version when an agent version follows it', () => {
        const parsed = parseChangelogEntry({ title: 'Yulor 2.10.55 / Agent 1.2.297 — Interactive cards', summary: '', markdown: '' } as ChangelogEntry);
        expect(parsed.version).toBe('2.10.55');
        expect(parsed.headline).toBe('Interactive cards');
        expect(parseChangelogEntry({ title: 'Yulor 2.9.0 — Plain', summary: '', markdown: '' } as ChangelogEntry).version).toBe('2.9.0');
    });
});

describe('member changelog view', () => {
    const cases: Array<[string, ChangelogEntry[], string]> = [];
    for (const v of ['2.10.55', '2.10.54', '2.10.52', '2.10.48']) {
        cases.push([`zh ${v}`, zhEntries, v], [`en ${v}`, enEntries, v]);
    }
    it.each(cases)('%s has no engineering leaks and keeps clean highlights', (_name, entries, version) => {
        const lang = entries === zhEntries ? 'zh-Hans' : 'en';
        const parsed = find(entries, version);
        const member = formatChangelogEntryForMember(parsed, lang);
        expect(member.version).toBe(version);
        expect(member.useRawMarkdownFallback).toBe(false);
        expect(member.headline.length).toBeGreaterThan(4);
        expect(member.items.length).toBeGreaterThan(0);
        const text = textOf(member);
        for (const leak of LEAKS) expect(text).not.toMatch(leak);
        expect(isInternalChangelogText(text)).toBe(false);
        for (const item of member.items) {
            expect(item.subItems).toEqual([]);
            expect((item.title ?? item.body).trim().length).toBeGreaterThan(3);
            expect(item.title ?? '').not.toMatch(/^(验证|Verification)/);
            expect(item.title ?? '').not.toMatch(/[（(]\s*[）)]|[+、，,]\s*$/);
        }
    });

    it('keeps every release in the timeline', () => {
        for (const entries of [zhEntries, enEntries]) {
            const member = entries.map(e => formatChangelogEntryForMember(parseChangelogEntry(e), entries === zhEntries ? 'zh-Hans' : 'en'));
            expect(member).toHaveLength(entries.length);
            for (const m of member) {
                expect(m.useRawMarkdownFallback).toBe(false);
                expect(m.items.length).toBeGreaterThan(0);
                expect(m.headline.trim()).not.toBe('');
                expect(textOf(m)).not.toMatch(/\b[\w-]+\.tsx?\b/);
            }
        }
    });

    it('keeps user-facing highlights from a feature release', () => {
        const zh = formatChangelogEntryForMember(find(zhEntries, '2.10.55'), 'zh-Hans');
        expect(zh.items.map(i => i.title)).toContain('钉钉单聊互动卡片与 Stream 卡片回调点选');
        expect(zh.headline).toBe('钉钉单聊全场景互动卡片与 Stream 回调点选，以及引擎切换失败放弃清理与计时/预检步骤修复');
        const en52 = formatChangelogEntryForMember(find(enEntries, '2.10.52'), 'en');
        expect(en52.headline).not.toMatch(/firewall/i);
        // A user-facing item is judged after its file list is stripped, so it survives.
        expect(formatChangelogEntryForMember(find(zhEntries, '2.10.52'), 'zh-Hans').items.map(i => i.title))
            .toContain('共享只读公司知识空间、成员双空间检索合并与群聊双锁只读挂载');
    });

    it('drops verification and backend governance items, falling back to one clean item', () => {
        const parsed = parseChangelogEntry({
            title: 'Yulor 9.9.9 / Agent 9.9.9 — Member firewall hardening',
            summary: '2026-01-01 · Hardens the `sharedAccountPolicyProxy.ts` firewall with exact-v1.',
            markdown: [
                '- **Strict firewall for daemon RPC (`a.ts` + `b.tsx`)**:',
                '  - internal detail `fooBar`',
                '- **Verification**: 300 unit tests pass.',
            ].join('\n'),
        } as ChangelogEntry);
        for (const [lang, title, lead] of [
            ['en', 'Stability & Performance', 'Ongoing improvements to responsiveness, reliability, and overall experience.'],
            ['zh-Hans', '稳定性与性能优化', '持续优化平台响应速度、连接稳定性与整体使用体验。'],
        ]) {
            const member = formatChangelogEntryForMember(parsed, lang);
            expect(member.version).toBe('9.9.9');
            expect(member.items).toEqual([{ kind: 'improve', title, body: lead, subItems: [] }]);
            expect(member.lead).toBe(lead);
            expect(member.headline).toBe(title);
        }
    });

    it('strips file lists, paths and internal symbols but keeps user-facing commands', () => {
        expect(sanitizeMemberText('卡片回调（`botBridge.ts` + `config.ts`）')).toBe('卡片回调');
        expect(sanitizeMemberText('Cards (`foo.ts`, `bar.tsx`) for DMs')).toBe('Cards for DMs');
        expect(sanitizeMemberText('订阅 `/v1.0/card/callback` 回调，回复 `/new` 新开会话')).toBe('订阅 回调，回复 `/new` 新开会话');
        expect(sanitizeMemberText('Uses `pendingEngineModel` and `UPPER_SNAKE` safely')).toBe('Uses and safely');
        expect(sanitizeMemberText('Yulor 2.10.55 / Agent 1.2.297 build')).toBe('Yulor 2.10.55 build');
    });
});
