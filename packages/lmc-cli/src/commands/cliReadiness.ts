import chalk from 'chalk';
import { detectCLIAvailability, type CLIAvailability } from '@/utils/detectCLI';

export interface CliReadinessItem {
    key: 'claude' | 'codex' | 'agy';
    label: string;
    installed: boolean;
    installHint: string;
}

export function buildCliReadinessItems(avail: CLIAvailability = detectCLIAvailability()): CliReadinessItem[] {
    return [
        {
            key: 'claude',
            label: 'Claude Code',
            installed: Boolean(avail.claude),
            installHint: 'npm i -g @anthropic-ai/claude-code && claude',
        },
        {
            key: 'codex',
            label: 'OpenAI Codex',
            installed: Boolean(avail.codex),
            installHint: 'npm i -g @openai/codex && codex',
        },
        {
            key: 'agy',
            label: 'Google Antigravity',
            installed: Boolean(avail.agy),
            installHint: 'yulor agy  (after installing Antigravity CLI)',
        },
    ];
}

export function printCliReadinessSummary(zh: boolean, avail: CLIAvailability = detectCLIAvailability()): CliReadinessItem[] {
    const items = buildCliReadinessItems(avail);
    const readyCount = items.filter((i) => i.installed).length;
    console.log('');
    console.log(chalk.bold(zh ? `AI CLI 引擎就绪体检 (${readyCount}/${items.length})` : `AI CLI Readiness Check (${readyCount}/${items.length})`));
    for (const item of items) {
        if (item.installed) {
            console.log(`  ${chalk.green('✓')} ${item.label.padEnd(20)} ${chalk.green(zh ? '已安装' : 'installed')}`);
        } else {
            console.log(`  ${chalk.yellow('○')} ${item.label.padEnd(20)} ${chalk.gray(zh ? '未检测到' : 'not found')}  ${chalk.cyan(item.installHint)}`);
        }
    }
    if (readyCount === 0) {
        console.log(chalk.yellow(
            zh
                ? '  提示：请至少安装并登录以上任一 CLI，即可在网页端发起会话。'
                : '  Tip: Install and sign into at least one CLI above to launch sessions from the Web UI.',
        ));
    }
    return items;
}
