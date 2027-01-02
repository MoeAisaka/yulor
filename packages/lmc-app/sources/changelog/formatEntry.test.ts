import { describe, expect, it } from 'vitest';
import zhChangelog from './changelog.json';
import enChangelog from './changelog.en.json';
import {
    formatRepositorySlug,
    inferChangelogItemKind,
    parseChangelogEntry,
    parseInlineCodeSegments,
} from './formatEntry';

describe('changelog/formatEntry', () => {
    it('keeps both latest versions aligned and the English release notes free of Chinese text', () => {
        const latest = [zhChangelog, enChangelog].map(log => {
            expect(log.latestTitle).toBe(log.entries[0].title);
            return parseChangelogEntry(log.entries[0]).version;
        });
        expect(latest[0]).toBe(latest[1]);
        expect(JSON.stringify(enChangelog)).not.toMatch(/\p{Script=Han}/u);
    });

    it('describes Codex v2 commentary classification in both 2.10.249 release notes', () => {
        for (const log of [zhChangelog, enChangelog]) {
            const entry = log.entries.find(row => row.title.includes('2.10.249'))!;
            expect(entry.markdown).toMatch(/Codex v2.*phase=commentary.*(?:思考与活动|thinking and activity).*(?:最终结论|final answer)/);
        }
    });

    it('documents the server-only DingTalk update with the unchanged Agent version', () => {
        for (const log of [zhChangelog, enChangelog]) {
            const entry = log.entries.find(row => row.title.includes('2.10.245'))!;
            expect(entry.summary).toContain('/runs');
            expect(entry.markdown).toMatch(/(?:仅更新服务端|Server changes only).*Web.*Agent.*1\.2\.383/);
        }
    });

    it('extracts version, clean headline, date, lead summary, and structured items for Yulor entries', () => {
        const entry2049 = zhChangelog.entries.find((e) => e.title.includes('2.0.49'));
        expect(entry2049).toBeDefined();
        const parsed = parseChangelogEntry(entry2049!);
        expect(parsed.version).toBe('2.0.49');
        expect(parsed.headline.startsWith('宿主机分级会话并发保护')).toBe(true);
        expect(parsed.headline).not.toContain('Yulor 2.0.49');
        expect(parsed.date).toBe('2026-12-03');
        expect(parsed.lead.startsWith('面向多人共用单台宿主机')).toBe(true);
        expect(parsed.useRawMarkdownFallback).toBe(false);
        expect(parsed.items.length).toBeGreaterThanOrEqual(4);
        expect(parsed.items[0].title).toBe('分层宿主机并发上限与管理员可视化调节');
        expect(parsed.items[0].body.length).toBeGreaterThan(20);
    });

    it('parses nested sub-bullets cleanly (e.g. 2.0.37 three-engine transfer)', () => {
        const transferEntry = zhChangelog.entries.find((e) => e.title.includes('2.0.37'));
        expect(transferEntry).toBeDefined();
        const parsed = parseChangelogEntry(transferEntry!);
        expect(parsed.useRawMarkdownFallback).toBe(false);
        expect(parsed.items[0].subItems.length).toBe(3);
        expect(parsed.items[0].subItems[0].title).toBe('Antigravity');
        expect(parsed.items[0].subItems[1].title).toBe('Claude Code');
        expect(parsed.items[0].subItems[2].title).toBe('Codex');
    });

    it('parses every real entry in both zh and en changelogs without throwing or dropping titles', () => {
        for (const entry of [...zhChangelog.entries, ...enChangelog.entries]) {
            const parsed = parseChangelogEntry(entry);
            expect(parsed.headline.length).toBeGreaterThan(0);
            expect(parsed.useRawMarkdownFallback || parsed.items.length > 0).toBe(true);
        }
    });

    it('classifies fix / security / feature / improve items in both Chinese and English', () => {
        expect(inferChangelogItemKind('消除附件消息下方的空白气泡', '')).toBe('fix');
        expect(inferChangelogItemKind('Fix Inline Image Attachment Rendering', '')).toBe('fix');
        expect(inferChangelogItemKind('共享会话实时权限校验稳定性修复', '')).toBe('fix');
        expect(inferChangelogItemKind('用户级提示词合规红线审查', '')).toBe('security');
        expect(inferChangelogItemKind('工作区问题诊断面板', '')).toBe('feature');
        expect(inferChangelogItemKind('品牌与视觉统一', '优化桌面侧栏布局')).toBe('improve');
        expect(inferChangelogItemKind('「更新日志」时间线折叠卡片重构', '自动解析分类标签（新增 / 修复 / 优化 / 安全）')).toBe('improve');
    });

    it('splits inline code and bold segments accurately', () => {
        expect(parseInlineCodeSegments('支持 `Ctrl/Cmd + Enter` 发送与 **一键归档**。')).toEqual([
            { type: 'text', text: '支持 ' },
            { type: 'code', text: 'Ctrl/Cmd + Enter' },
            { type: 'text', text: ' 发送与 ' },
            { type: 'bold', text: '一键归档' },
            { type: 'text', text: '。' },
        ]);
    });

    it('formats GitHub repository URL into owner/repo slug', () => {
        expect(formatRepositorySlug('https://github.com/MoeAisaka/yulor')).toBe('MoeAisaka/yulor');
        expect(formatRepositorySlug('https://github.com/MoeAisaka/yulor/')).toBe('MoeAisaka/yulor');
    });
});

it('documents manual primary access and ordered, opt-in failover in both Wave 1 entries', () => {
    const entry = (data: typeof enChangelog) => data.entries.find(row => row.title.includes('2.10.242'))!.markdown;
    expect(entry(zhChangelog)).toMatch(/主引擎，无需个人集群权限.*显式配置 allowedEngines.*按配置顺序/);
    expect(entry(enChangelog)).toMatch(/primary engine.*without personal cluster access.*explicit allowedEngines.*order/);
    expect(JSON.stringify(enChangelog)).not.toMatch(/[\u3400-\u9fff]/);
});
