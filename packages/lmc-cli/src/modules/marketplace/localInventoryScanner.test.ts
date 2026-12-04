import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanLocalInstalledCapabilities } from './localInventoryScanner';

describe('localInventoryScanner', () => {
    it('discovers MCPs, Skills, and Workflows, marks only stateless public MCPs shareable, and leaks zero secrets', () => {
        const home = mkdtempSync(join(tmpdir(), 'yulor-local-inv-'));
        try {
            // AGY MCP config with secret URL + privileged host MCP + disabled entry
            mkdirSync(join(home, '.gemini', 'config'), { recursive: true });
            writeFileSync(join(home, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({
                mcpServers: {
                    'dingtalk-docs': {
                        serverUrl: 'https://mcp-gw.dingtalk.com/server/75b35156a1a41d90deadbeef1234',
                        headers: { Authorization: 'Bearer TOP_SECRET_HEADER' },
                    },
                    'chrome-bridge': {
                        command: 'node',
                        args: ['/secret/path/bridge.js'],
                    },
                    'yulor-desktop': {
                        command: 'node',
                        args: ['/opt/yulor-desktop.js'],
                    },
                    'disabled-srv': {
                        command: 'node',
                        disabled: true,
                    },
                },
            }));

            // Claude MCP config with a public stateless MCP (ui-skills) + secret figma
            writeFileSync(join(home, '.claude.json'), JSON.stringify({
                mcpServers: {
                    figma: { command: 'npx', args: ['-y', 'figma-mcp'], env: { FIGMA_API_KEY: 'FIGMA_SECRET_999' } },
                    'ui-skills': { url: 'https://www.ui-skills.com/mcp' },
                },
            }));

            // Codex TOML MCP config with public docs MCP, stateless stdio MCP, privileged computer-use, and secret yunxiao
            mkdirSync(join(home, '.codex'), { recursive: true });
            writeFileSync(join(home, '.codex', 'config.toml'), [
                '[mcp_servers.yunxiao]',
                'command = "npx"',
                'args = ["yunxiao-mcp"]',
                '',
                '[mcp_servers.yunxiao.env]',
                'YUNXIAO_ACCESS_TOKEN = "CODEX_SECRET_ABC"',
                '',
                '[mcp_servers.openaiDeveloperDocs]',
                'url = "https://developers.openai.com/mcp"',
                '',
                '[mcp_servers.node_repl]',
                'command = "node"',
                'args = ["--experimental-repl"]',
                '',
                '[mcp_servers.computer-use]',
                'command = "node"',
                'args = ["computer-use.js"]',
                '',
                '[mcp_servers.off_srv]',
                'url = "https://example.invalid"',
                'disabled = true',
            ].join('\n'));

            // Skills (including a .bak dir and a dir without SKILL.md which must be skipped)
            mkdirSync(join(home, '.agents', 'skills', 'brainstorming'), { recursive: true });
            writeFileSync(
                join(home, '.agents', 'skills', 'brainstorming', 'SKILL.md'),
                '---\nname: brainstorming\ndescription: Resolve open design choices\n---\nBody here',
            );
            mkdirSync(join(home, '.agents', 'skills', 'grill-me.bak-20261008'), { recursive: true });
            writeFileSync(join(home, '.agents', 'skills', 'grill-me.bak-20261008', 'SKILL.md'), '---\nname: stale\n---');
            mkdirSync(join(home, '.agents', 'skills', 'not-a-skill'), { recursive: true });

            // Workflows (excluding Yulor-managed manifest file)
            mkdirSync(join(home, '.codex', 'prompts'), { recursive: true });
            writeFileSync(join(home, '.codex', 'prompts', '.yulor-marketplace-workflows.json'), JSON.stringify(['daily-recap.md']));
            writeFileSync(join(home, '.codex', 'prompts', 'daily-recap.md'), '---\ndescription: Managed\n---');
            writeFileSync(join(home, '.codex', 'prompts', 'my-release.md'), '---\ndescription: Custom local release flow\n---\nStep 1');

            const report = scanLocalInstalledCapabilities({
                machineId: 'mach-1',
                machineName: 'TestMac',
                homeDir: home,
            });

            const serialized = JSON.stringify(report);
            // Zero secret values may ever appear in the scanned report
            expect(serialized).not.toContain('75b35156a1a41d90deadbeef1234');
            expect(serialized).not.toContain('TOP_SECRET_HEADER');
            expect(serialized).not.toContain('FIGMA_SECRET_999');
            expect(serialized).not.toContain('CODEX_SECRET_ABC');

            // Only stateless public MCPs are marked shareable; privileged/credentialed MCPs stay non-shareable
            expect(report.mcps.find((m) => m.serverName === 'ui-skills')).toMatchObject({
                shareable: true,
                shareableMcp: { transport: 'http', url: 'https://www.ui-skills.com/mcp' },
            });
            expect(report.mcps.find((m) => m.serverName === 'openaiDeveloperDocs')).toMatchObject({
                shareable: true,
                shareableMcp: { transport: 'http', url: 'https://developers.openai.com/mcp' },
            });
            expect(report.mcps.find((m) => m.serverName === 'node_repl')).toMatchObject({
                shareable: true,
                shareableMcp: { transport: 'stdio', command: 'node', args: ['--experimental-repl'] },
            });
            expect(report.mcps.find((m) => m.serverName === 'chrome-bridge')?.shareable).toBeUndefined();
            expect(report.mcps.find((m) => m.serverName === 'yulor-desktop')?.shareable).toBeUndefined();
            expect(report.mcps.find((m) => m.serverName === 'computer-use')?.shareable).toBeUndefined();
            expect(report.mcps.find((m) => m.serverName === 'dingtalk-docs')?.shareable).toBeUndefined();
            expect(report.mcps.find((m) => m.serverName === 'yunxiao')?.shareable).toBeUndefined();

            expect(report.skills[0]).toMatchObject({
                slug: 'brainstorming',
                name: 'brainstorming',
                description: 'Resolve open design choices',
                sources: ['agents'],
            });
            expect(report.skills[0].content).toContain('Body here');
            expect(report.workflows[0]).toMatchObject({
                slashCommand: 'my-release',
                description: 'Custom local release flow',
            });
            expect(report.workflows[0].content).toContain('Step 1');
        } finally {
            rmSync(home, { recursive: true, force: true });
        }
    });
});
