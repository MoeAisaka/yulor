import { describe, expect, it } from 'vitest';
import {
    CUSTOM_STARTER_TEMPLATES,
    deriveSafeSlug,
    extractWorkflowPlaceholders,
    hasForbiddenContextMarker,
    parseMarkdownCapabilityImport,
    parseMcpQuickImport,
    tokenizeArgsLine,
} from './customCapabilityParser';

const SAFE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;

describe('deriveSafeSlug', () => {
    it('keeps valid ASCII slugs and normalizes spaces/symbols', () => {
        expect(deriveSafeSlug('My Weekly Report!', 'skill')).toBe('my-weekly-report');
        expect(deriveSafeSlug('__foo_bar__', 'mcp')).toBe('foo_bar');
    });

    it('produces deterministic server-valid slugs for Chinese-only and 1-char names', () => {
        const s1 = deriveSafeSlug('周报助手', 'skill');
        const s2 = deriveSafeSlug('周报助手', 'skill');
        const s3 = deriveSafeSlug('日报助手', 'skill');
        expect(s1).toBe(s2);
        expect(s1).not.toBe(s3);
        expect(SAFE_SLUG_RE.test(s1)).toBe(true);

        const oneChar = deriveSafeSlug('1号周报', 'workflow');
        expect(SAFE_SLUG_RE.test(oneChar)).toBe(true);
        expect(oneChar).toBe('wf-1');
    });
});

describe('parseMcpQuickImport', () => {
    it('parses fenced multi-server mcpServers JSON', () => {
        const raw = [
            '```json',
            JSON.stringify({
                mcpServers: {
                    fetch: {
                        command: 'uvx',
                        args: ['mcp-server-fetch'],
                    },
                    docs: {
                        url: 'https://docs.example.com/sse',
                        headers: { Authorization: 'Bearer YOUR_TOKEN' },
                    },
                },
            }),
            '```',
        ].join('\n');

        const res = parseMcpQuickImport(raw, true);
        expect(res.ok).toBe(true);
        expect(res.candidates).toHaveLength(2);
        expect(res.candidates[0]).toMatchObject({
            serverName: 'fetch',
            transport: 'stdio',
            command: 'uvx',
            argsText: 'mcp-server-fetch',
        });
        expect(res.candidates[1]).toMatchObject({
            serverName: 'docs',
            transport: 'sse',
            url: 'https://docs.example.com/sse',
            headersText: 'Authorization: Bearer YOUR_TOKEN',
            secretHints: ['Authorization'],
        });
    });

    it('parses partial JSON server snippet without outer braces', () => {
        const raw = `"github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "env": { "GITHUB_TOKEN": "ghp_xxx" } }`;
        const res = parseMcpQuickImport(raw);
        expect(res.ok).toBe(true);
        expect(res.candidates[0]).toMatchObject({
            serverName: 'github',
            transport: 'stdio',
            command: 'npx',
            argsText: '-y @modelcontextprotocol/server-github',
            envText: 'GITHUB_TOKEN=ghp_xxx',
            secretHints: ['GITHUB_TOKEN'],
        });
    });

    it('parses bare HTTP(S) URLs and rejects non-HTTP schemes', () => {
        const ok = parseMcpQuickImport('https://mcp.example.com/v1/mcp');
        expect(ok.ok).toBe(true);
        expect(ok.candidates[0]).toMatchObject({
            transport: 'http',
            url: 'https://mcp.example.com/v1/mcp',
        });

        const bad = parseMcpQuickImport('javascript:alert(1)');
        expect(bad.ok).toBe(false);
    });

    it('parses CLI commands with leading prompt, env vars, and quoted args', () => {
        const res = parseMcpQuickImport('$ API_KEY=secret123 npx -y @playwright/mcp@latest --output-dir "/tmp/my dir"');
        expect(res.ok).toBe(true);
        const cand = res.candidates[0];
        expect(cand.transport).toBe('stdio');
        expect(cand.command).toBe('npx');
        expect(cand.envText).toBe('API_KEY=secret123');
        expect(tokenizeArgsLine(cand.argsText ?? '')).toEqual([
            '-y',
            '@playwright/mcp@latest',
            '--output-dir',
            '/tmp/my dir',
        ]);
    });

    it('parses claude mcp add one-liners for both HTTP and Stdio', () => {
        const httpRes = parseMcpQuickImport('claude mcp add --transport http linear https://mcp.linear.app/mcp -H "Authorization: Bearer tok"');
        expect(httpRes.ok).toBe(true);
        expect(httpRes.candidates[0]).toMatchObject({
            serverName: 'linear',
            transport: 'http',
            url: 'https://mcp.linear.app/mcp',
            headersText: 'Authorization: Bearer tok',
        });

        const stdioRes = parseMcpQuickImport('claude mcp add -e TOKEN=abc my-tool -- uvx mcp-server-fetch');
        expect(stdioRes.ok).toBe(true);
        expect(stdioRes.candidates[0]).toMatchObject({
            serverName: 'my-tool',
            transport: 'stdio',
            command: 'uvx',
            argsText: 'mcp-server-fetch',
            envText: 'TOKEN=abc',
        });

        const rejectedRemote = parseMcpQuickImport('claude mcp add --transport HTTP bad file:///etc/passwd');
        expect(rejectedRemote.ok).toBe(false);

        const missingRemoteUrl = parseMcpQuickImport('claude mcp add --transport sse missing-url');
        expect(missingRemoteUrl.ok).toBe(false);
    });
});

describe('parseMarkdownCapabilityImport', () => {
    it('extracts YAML frontmatter and retains it for SKILL.md while stripping it for workflows', () => {
        const raw = [
            '---',
            'name: SQL Review Helper',
            'description: "Check MySQL DDL indexes and migrations"',
            'slug: sql-review-helper',
            '---',
            '',
            '# SQL Review Helper',
            'Inspect indexes before applying DDL.',
        ].join('\n');

        const skill = parseMarkdownCapabilityImport(raw, 'skill', 'SKILL.md');
        expect(skill.name).toBe('SQL Review Helper');
        expect(skill.description).toBe('Check MySQL DDL indexes and migrations');
        expect(skill.slug).toBe('sql-review-helper');
        expect(skill.content).toContain('---');

        const wf = parseMarkdownCapabilityImport(raw, 'workflow', 'review.md');
        expect(wf.content.startsWith('# SQL Review Helper')).toBe(true);
        expect(wf.content).not.toContain('name: SQL Review Helper');
    });

    it('falls back to first heading and summary line without frontmatter', () => {
        const raw = '# 会议纪要整理\n从会议记录中提取核心结论与行动项。\n\n- 步骤 1';
        const parsed = parseMarkdownCapabilityImport(raw, 'skill', 'SKILL.md');
        expect(parsed.name).toBe('会议纪要整理');
        expect(parsed.description).toBe('从会议记录中提取核心结论与行动项。');
        expect(parsed.slug && SAFE_SLUG_RE.test(parsed.slug)).toBe(true);
    });
});

describe('extractWorkflowPlaceholders', () => {
    it('extracts valid deduplicated inputs and flags non-ASCII placeholders', () => {
        const scan = extractWorkflowPlaceholders(
            '检查 {{service_name}} 的变更 {{change_scope}}，再次核对 {{service_name}}，以及 {{中文变量}}。',
        );
        expect(scan.inputs.map((i) => i.key)).toEqual(['service_name', 'change_scope']);
        expect(scan.inputs[0].label).toBe('服务或项目名');
        expect(scan.unsupportedPlaceholders).toEqual(['中文变量']);
    });
});

describe('CUSTOM_STARTER_TEMPLATES', () => {
    it('every starter template passes slug and safety invariants', () => {
        for (const kind of ['mcp', 'skill', 'workflow', 'context'] as const) {
            expect(CUSTOM_STARTER_TEMPLATES[kind].length).toBeGreaterThanOrEqual(3);
            for (const tpl of CUSTOM_STARTER_TEMPLATES[kind]) {
                if (tpl.slug) {
                    expect(SAFE_SLUG_RE.test(tpl.slug)).toBe(true);
                }
                if (tpl.mcp) {
                    expect(SAFE_SLUG_RE.test(tpl.mcp.serverName)).toBe(true);
                }
                if (tpl.content) {
                    expect(hasForbiddenContextMarker(tpl.content)).toBe(false);
                }
                if (kind === 'workflow' && tpl.content) {
                    const scan = extractWorkflowPlaceholders(tpl.content);
                    expect(scan.inputs.length).toBeGreaterThan(0);
                    expect(scan.unsupportedPlaceholders).toEqual([]);
                }
            }
        }
    });
});
