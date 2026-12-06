import chalk from 'chalk';
import os from 'node:os';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { readSettings } from '@/persistence';
import { handleConnectServer } from './connectServer';
import { printCliReadinessSummary } from './cliReadiness';
import { install as installDaemonAutostart } from '@/daemon/install';

export { buildCliReadinessItems, printCliReadinessSummary, type CliReadinessItem } from './cliReadiness';

function detectDefaultZh(args: string[]): boolean {
    const langIdx = args.findIndex((a) => a === '--lang' || a.startsWith('--lang='));
    if (langIdx >= 0) {
        const raw = args[langIdx].includes('=') ? args[langIdx].split('=')[1] : args[langIdx + 1];
        if (raw) return raw.toLowerCase().startsWith('zh');
    }
    const envLang = (process.env.LC_ALL || process.env.LANG || '').toLowerCase();
    return envLang.startsWith('zh');
}

function parseServerArg(args: string[]): string | undefined {
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--server' || args[i] === '-s') return args[i + 1];
        if (args[i].startsWith('--server=')) return args[i].slice('--server='.length);
    }
    return undefined;
}

async function probeCenterHealth(origin: string): Promise<{ ok: boolean; error?: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const normalized = origin.replace(/\/+$/, '');
        const res = await fetch(`${normalized}/health`, { signal: controller.signal });
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    } finally {
        clearTimeout(timer);
    }
}

export async function handleSetupCommand(args: string[]): Promise<void> {
    if (args.includes('--help') || args.includes('-h')) {
        console.log(`
${chalk.bold('yulor setup')} - Interactive guided setup for this execution machine

${chalk.bold('Usage:')}
  yulor setup [--lang zh|en] [--server <url>]

${chalk.bold('What it guides you through:')}
  1. Choose language & verify Yulor Centre connectivity (/health)
  2. Pair this machine and start the background agent daemon
  3. Scan installed AI CLIs (Claude Code, OpenAI Codex, Antigravity)
  4. Optionally install user-level boot auto-start (no sudo needed)
`);
        return;
    }

    const rl = createInterface({ input, output });
    const ask = async (prompt: string, fallback: string): Promise<string> => {
        const suffix = fallback ? ` [${fallback}]` : '';
        const answer = (await rl.question(`${prompt}${suffix}: `)).trim();
        return answer || fallback;
    };

    try {
        let zh = detectDefaultZh(args);
        if (!args.some((a) => a === '--lang' || a.startsWith('--lang='))) {
            console.log(chalk.bold.cyan('\n============================================================'));
            console.log(chalk.bold.cyan('  Yulor Execution Machine Setup / 执行机傻瓜式引导接入'));
            console.log(chalk.bold.cyan('============================================================'));
            console.log('  1) 简体中文');
            console.log('  2) English');
            const pick = await ask('Choose language / 请选择语言 (1/2)', zh ? '1' : '2');
            zh = pick !== '2' && !pick.toLowerCase().startsWith('en');
        }

        const t = (zhText: string, enText: string) => (zh ? zhText : enText);
        const settings = await readSettings();
        const defaultUrl = parseServerArg(args) || settings.serverUrl || 'http://localhost:4193';

        // Step 1: Center URL + connectivity check
        console.log(chalk.bold.cyan(`\n==> ${t('第 1/4 步 · 确认 Yulor 中心地址与连通性', 'Step 1/4 · Verify Yulor Centre URL & Connectivity')}`));
        let targetUrl = defaultUrl;
        while (true) {
            targetUrl = await ask(t('请输入 Yulor 中心地址', 'Enter Yulor Centre URL'), targetUrl);
            if (!/^https?:\/\//i.test(targetUrl)) {
                targetUrl = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.)/i.test(targetUrl)
                    ? `http://${targetUrl}`
                    : `https://${targetUrl}`;
            }
            console.log(chalk.gray(t(`正在探测 ${targetUrl}/health ...`, `Checking ${targetUrl}/health ...`)));
            const probe = await probeCenterHealth(targetUrl);
            if (probe.ok) {
                console.log(chalk.green(`✓ ${t('中心健康检查通过', 'Centre health check passed')}`));
                break;
            }
            console.log(chalk.red(`✗ ${t(`无法连接 ${targetUrl} (${probe.error})`, `Cannot reach ${targetUrl} (${probe.error})`)}`));
            console.log(chalk.yellow(t(
                '  排查建议：确认中心容器正在运行、防火墙/端口已放行，且协议（http/https）和端口号填写正确。',
                '  Check that the Yulor centre container is running, firewall ports are open, and scheme/port match.',
            )));
            const retry = await ask(t('重新输入地址？(Y/n)', 'Try another URL? (Y/n)'), 'Y');
            if (retry.toLowerCase().startsWith('n')) {
                throw new Error(t('中心地址不可达，已取消接入。', 'Centre unreachable; setup cancelled.'));
            }
        }

        // Close readline before handleConnectServer in case interactive auth reads stdin
        rl.close();

        // Step 2: Pair + start background daemon
        console.log(chalk.bold.cyan(`\n==> ${t('第 2/4 步 · 配对本机并启动后台 Agent 守护进程', 'Step 2/4 · Pair Machine & Start Background Daemon')}`));
        await handleConnectServer(targetUrl, ['--skip-health', '--quiet-readiness']);

        // Step 3: AI CLI Readiness
        console.log(chalk.bold.cyan(`\n==> ${t('第 3/4 步 · 检测本机 AI CLI 引擎', 'Step 3/4 · Check Installed AI CLI Engines')}`));
        printCliReadinessSummary(zh);

        // Step 4: Optional boot autostart
        const rl2 = createInterface({ input, output });
        try {
            console.log(chalk.bold.cyan(`\n==> ${t('第 4/4 步 · 开机自动启动守护进程（免 sudo）', 'Step 4/4 · Boot Auto-Start Service (No sudo)')}`));
            const platLabel = process.platform === 'darwin'
                ? 'macOS LaunchAgent'
                : process.platform === 'linux'
                    ? 'Linux systemd --user'
                    : process.platform === 'win32'
                        ? 'Windows Scheduled Task (ONLOGON)'
                        : process.platform;
            const autoAns = (await rl2.question(
                `${t(`是否配置开机自动拉起 Yulor Agent（${platLabel}）？(Y/n)`, `Enable boot auto-start via ${platLabel}? (Y/n)`)} [Y]: `,
            )).trim();
            if (!autoAns || !autoAns.toLowerCase().startsWith('n')) {
                try {
                    await installDaemonAutostart();
                } catch (err) {
                    console.log(chalk.yellow(t(
                        `! 自动安装开机自启未完成：${err instanceof Error ? err.message : String(err)}（稍后可手动运行 yulor daemon install）`,
                        `! Boot auto-start skipped: ${err instanceof Error ? err.message : String(err)} (run 'yulor daemon install' later)`,
                    )));
                }
            }
        } finally {
            rl2.close();
        }

        console.log(chalk.bold.green('\n============================================================'));
        console.log(chalk.bold.green(`  ${t(`执行机 ${os.hostname()} 接入完成！现在可以直接打开浏览器发起对话`, `Machine ${os.hostname()} is ready! Open your browser to start a session`)}`));
        console.log(chalk.bold.green('============================================================'));
        console.log(`  Web UI:  ${chalk.cyan(targetUrl)}`);
        console.log(`  ${t('常用命令', 'Useful commands')}: yulor · yulor codex · yulor agy · yulor doctor\n`);
    } catch (err) {
        rl.close();
        throw err;
    }
}
