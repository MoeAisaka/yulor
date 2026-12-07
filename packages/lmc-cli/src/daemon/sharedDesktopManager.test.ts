import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { discoverHostDesktopMcpServer } from './sharedDesktopManager';

describe('discoverHostDesktopMcpServer', () => {
    const dirs: string[] = [];

    afterEach(() => {
        for (const d of dirs.splice(0)) {
            rmSync(d, { recursive: true, force: true });
        }
    });

    it('discovers yulor-desktop from host Antigravity mcp_config.json and binds shared LMC_DESKTOP_LOCK_FILE', () => {
        const root = mkdtempSync(join(tmpdir(), 'yulor-desktop-mgr-'));
        dirs.push(root);
        const hostHome = join(root, 'home');
        const lmcHome = join(root, 'lmc-agent');
        const toolsDir = join(hostHome, '.lmc', 'tools');
        mkdirSync(join(hostHome, '.gemini', 'config'), { recursive: true });
        mkdirSync(toolsDir, { recursive: true });

        const lockScript = join(toolsDir, 'desktop-lock-mcp.mjs');
        const desktopBin = join(toolsDir, 'lmc-peekaboo');
        writeFileSync(lockScript, '// lock');
        writeFileSync(desktopBin, '#!/bin/sh');

        writeFileSync(
            join(hostHome, '.gemini', 'config', 'mcp_config.json'),
            JSON.stringify({
                mcpServers: {
                    'yulor-desktop': {
                        command: process.execPath,
                        args: [lockScript, '--', desktopBin, 'mcp'],
                        env: {
                            ANONYMIZED_TELEMETRY: 'false',
                            PYTHONUTF8: '1',
                            SECRET_HOST_TOKEN: 'must-be-dropped',
                        },
                    },
                },
            }),
        );

        const found = discoverHostDesktopMcpServer({ hostHomeDir: hostHome, lmcHomeDir: lmcHome });
        expect(found).toEqual({
            command: process.execPath,
            args: [lockScript, '--', desktopBin, 'mcp', '--allow-foreground'],
            env: {
                LMC_DESKTOP_LOCK_FILE: join(lmcHome, 'desktop-write.lock'),
                ANONYMIZED_TELEMETRY: 'false',
                PYTHONUTF8: '1',
            },
        });
        expect((found?.env as any).SECRET_HOST_TOKEN).toBeUndefined();

        const memberFound = discoverHostDesktopMcpServer({
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            allowForeground: false,
        });
        expect(memberFound?.args).toEqual([lockScript, '--', desktopBin, 'mcp']);
    });

    it('falls back to computer-use.json when mcp_config.json lacks yulor-desktop', () => {
        const root = mkdtempSync(join(tmpdir(), 'yulor-desktop-cu-'));
        dirs.push(root);
        const hostHome = join(root, 'home');
        const lmcHome = join(root, 'lmc-agent');
        mkdirSync(hostHome, { recursive: true });
        mkdirSync(lmcHome, { recursive: true });

        const lockScript = join(lmcHome, 'desktop-lock-mcp.mjs');
        const peekaboo = join(lmcHome, 'lmc-peekaboo');
        writeFileSync(lockScript, '// lock');
        writeFileSync(peekaboo, '#!/bin/sh');
        writeFileSync(
            join(lmcHome, 'computer-use.json'),
            JSON.stringify({
                version: 1,
                enabled: true,
                engines: ['claude'],
                desktop: {
                    command: process.execPath,
                    args: [lockScript, '--', peekaboo, 'mcp'],
                },
            }),
        );

        const found = discoverHostDesktopMcpServer({ hostHomeDir: hostHome, lmcHomeDir: lmcHome });
        expect(found).toEqual({
            command: process.execPath,
            args: [lockScript, '--', peekaboo, 'mcp', '--allow-foreground'],
            env: {
                LMC_DESKTOP_LOCK_FILE: join(lmcHome, 'desktop-write.lock'),
            },
        });
    });

    it('returns null if referenced executable does not exist on disk', () => {
        const root = mkdtempSync(join(tmpdir(), 'yulor-desktop-missing-'));
        dirs.push(root);
        const hostHome = join(root, 'home');
        const lmcHome = join(root, 'lmc-agent');
        mkdirSync(join(hostHome, '.gemini', 'config'), { recursive: true });
        writeFileSync(
            join(hostHome, '.gemini', 'config', 'mcp_config.json'),
            JSON.stringify({
                mcpServers: {
                    'yulor-desktop': {
                        command: process.execPath,
                        args: [join(root, 'nonexistent-lock.mjs')],
                    },
                },
            }),
        );

        expect(discoverHostDesktopMcpServer({ hostHomeDir: hostHome, lmcHomeDir: lmcHome })).toBeNull();
    });

    it('rejects relative non-node commands to prevent PATH hijacking, resolves bare node to absolute execPath, and sorts macOS semver dirs properly', () => {
        const root = mkdtempSync(join(tmpdir(), 'yulor-desktop-sec-'));
        dirs.push(root);
        const hostHome = join(root, 'home');
        const lmcHome = join(root, 'lmc-agent');
        const toolsDir = join(hostHome, '.lmc', 'tools');
        mkdirSync(join(hostHome, '.gemini', 'config'), { recursive: true });
        mkdirSync(join(toolsDir, 'computer-use-9.2.0'), { recursive: true });
        mkdirSync(join(toolsDir, 'computer-use-10.0.0'), { recursive: true });
        mkdirSync(join(toolsDir, 'computer-use-10.0.0-compat-1'), { recursive: true });

        const lockScript = join(toolsDir, 'desktop-lock-mcp.mjs');
        writeFileSync(lockScript, '// lock');
        writeFileSync(join(toolsDir, 'computer-use-9.2.0', 'lmc-peekaboo'), '#!/bin/sh');
        writeFileSync(join(toolsDir, 'computer-use-10.0.0', 'lmc-peekaboo'), '#!/bin/sh');
        writeFileSync(join(toolsDir, 'computer-use-10.0.0-compat-1', 'lmc-peekaboo'), '#!/bin/sh');

        // Relative non-node command is rejected and falls through to macOS semver scan (picking 10.0.0 over 9.2.0 and 10.0.0-compat-1)
        writeFileSync(
            join(hostHome, '.gemini', 'config', 'mcp_config.json'),
            JSON.stringify({
                mcpServers: {
                    'yulor-desktop': {
                        command: 'evil-relative-wrapper',
                        args: [lockScript],
                    },
                },
            }),
        );
        const fallback = discoverHostDesktopMcpServer({
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            platform: 'darwin',
            nodeExecutable: process.execPath,
        });
        expect(fallback?.command).toBe(process.execPath);
        expect(fallback?.args).toEqual([lockScript, '--', join(toolsDir, 'computer-use-10.0.0', 'lmc-peekaboo'), 'mcp', '--allow-foreground']);

        // Shared member sessions strip --allow-foreground so members cannot hijack host foreground UI
        const memberFallback = discoverHostDesktopMcpServer({
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            platform: 'darwin',
            nodeExecutable: process.execPath,
            allowForeground: false,
        });
        expect(memberFallback?.args).toEqual([lockScript, '--', join(toolsDir, 'computer-use-10.0.0', 'lmc-peekaboo'), 'mcp']);

        // Bare 'node' resolves to absolute nodeExecutable and preserves explicit absolute LMC_DESKTOP_LOCK_FILE
        const customLock = join(root, 'shared.lock');
        writeFileSync(
            join(hostHome, '.gemini', 'config', 'mcp_config.json'),
            JSON.stringify({
                mcpServers: {
                    'yulor-desktop': {
                        command: 'node',
                        args: [lockScript],
                        env: { LMC_DESKTOP_LOCK_FILE: customLock },
                    },
                },
            }),
        );
        const pinned = discoverHostDesktopMcpServer({
            hostHomeDir: hostHome,
            lmcHomeDir: lmcHome,
            nodeExecutable: process.execPath,
        });
        expect(pinned?.command).toBe(process.execPath);
        expect(pinned?.env.LMC_DESKTOP_LOCK_FILE).toBe(customLock);
    });
});
