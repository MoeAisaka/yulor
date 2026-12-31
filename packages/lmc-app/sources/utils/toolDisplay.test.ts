import { describe, expect, it, vi } from 'vitest';
import { ToolCall } from '@/sync/typesMessage';
import {
    getCollapsedToolLabel,
    getToolActivityLabel,
    getTimelineToolLabel,
    getTerminalToolCommand,
    getToolSummaryCategory,
    getToolSummaryDetail,
    isTerminalToolName,
    shouldRenderToolCardHeader,
    shouldUseCompactToolRow,
} from './toolDisplay';

let mockChinese = false;
vi.mock('@/text', () => ({
    t: (key: string, params?: { count?: number }) => `${key}:${params?.count ?? ''}`,
    isChineseLanguage: () => mockChinese,
}));

function tool(name: string, input: unknown): ToolCall {
    return {
        name,
        state: 'completed',
        input,
        createdAt: 1,
        startedAt: 1,
        completedAt: 2,
        description: null,
    };
}

describe('terminal tool display helpers', () => {
    it('detects command-like terminal tools', () => {
        expect(isTerminalToolName('Bash')).toBe(true);
        expect(isTerminalToolName('CodexBash')).toBe(true);
        expect(isTerminalToolName('GeminiBash')).toBe(true);
        expect(isTerminalToolName('execute')).toBe(true);
        expect(isTerminalToolName('run_command')).toBe(true);
        expect(isTerminalToolName('Read')).toBe(false);
    });

    it('extracts one-line command summaries from shell tools', () => {
        expect(getTerminalToolCommand(tool('Bash', { command: 'pnpm test' }))).toBe('pnpm test');

        expect(getTerminalToolCommand(tool(
            'CodexBash',
            {
                command: ['/usr/bin/zsh', '-lc', 'git status --short'],
                parsed_cmd: [{ type: 'bash', cmd: 'git status --short' }],
            },
        ))).toBe('git status --short');
    });

    it('extracts Gemini execute titles without cwd metadata', () => {
        expect(getTerminalToolCommand(tool(
            'execute',
            { toolCall: { title: 'rm tmp.txt [current working directory /repo] (cleanup)' } },
        ))).toBe('rm tmp.txt');
    });

    it('hides card headers for tools that already name each changed file', () => {
        for (const platform of ['web', 'ios', 'android']) {
            expect(shouldRenderToolCardHeader('CodexPatch', platform)).toBe(false);
            expect(shouldRenderToolCardHeader('GeminiPatch', platform)).toBe(false);
        }
        // Everything else still needs a header to say what it was.
        expect(shouldRenderToolCardHeader('CodexBash', 'web')).toBe(true);
        expect(shouldRenderToolCardHeader('CodexDiff', 'ios')).toBe(true);
    });

    it('classifies tools for compact transcript rows', () => {
        expect(getToolSummaryCategory('CodexBash')).toBe('terminal');
        expect(getToolSummaryCategory('exec_command')).toBe('terminal');
        expect(getToolSummaryCategory('run_command')).toBe('terminal');
        expect(getToolSummaryCategory('CodexPatch')).toBe('edit');
        expect(getToolSummaryCategory('apply_patch')).toBe('edit');
        expect(getToolSummaryCategory('edit_file')).toBe('edit');
        expect(getToolSummaryCategory('write_file')).toBe('edit');
        expect(getToolSummaryCategory('Read')).toBe('read');
        expect(getToolSummaryCategory('read_agent_history')).toBe('read');
        expect(getToolSummaryCategory('Grep')).toBe('search');
        expect(getToolSummaryCategory('list_workspaces')).toBe('search');
        expect(getToolSummaryCategory('WebFetch')).toBe('web');
        expect(getToolSummaryCategory('search_web')).toBe('web');
        expect(getToolSummaryCategory('spawn_agent')).toBe('task');
        expect(getToolSummaryCategory('update_steps')).toBe('task');
    });

    it('extracts compact transcript row details', () => {
        expect(getToolSummaryDetail(tool('CodexBash', {
            command: ['/usr/bin/zsh', '-lc', 'git status --short'],
            parsed_cmd: [{ type: 'bash', cmd: 'git status --short' }],
        }))).toBe('git status --short');

        expect(getToolSummaryDetail(tool('CodexPatch', {
            changes: {
                'README-RU.md': { kind: { type: 'update' } },
            },
        }))).toBe('README-RU.md');

        expect(getToolSummaryDetail(tool('MultiEdit', {
            file_path: '/repo/src/app.tsx',
        }))).toBe('/repo/src/app.tsx');

        expect(getToolSummaryDetail(tool('exec_command', {
            cmd: 'pnpm test',
        }))).toBe('pnpm test');

        expect(getToolSummaryDetail(tool('read_file', {
            target_file: '/repo/src/app.tsx',
        }))).toBe('/repo/src/app.tsx');
    });

    it('builds one human-readable label for compact activity rows', () => {
        expect(getToolActivityLabel(tool('CodexBash', {
            command: ['/usr/bin/zsh', '-lc', 'git status --short'],
            parsed_cmd: [{ type: 'bash', cmd: 'git status --short' }],
        }))).toBe('toolGroup.ranCommands:1: git status --short');

        expect(getToolActivityLabel(tool('Read', {
            file_path: '/repo/src/app.tsx',
        }))).toBe('toolGroup.readFiles:1: /repo/src/app.tsx');

        const describedTool = tool('CodexPatch', {
            changes: { 'README.md': { kind: { type: 'update' } } },
        });
        describedTool.description = 'Updated the README';
        expect(getToolActivityLabel(describedTool)).toBe('Updated the README');

        expect(getToolActivityLabel(tool('mcp__linear__create_issue', {})))
            .toBe('MCP: Linear Create Issue');

        const rigCommand = tool('exec_command', { cmd: 'git status --short' });
        rigCommand.description = 'Running Exec Command';
        expect(getToolActivityLabel(rigCommand))
            .toBe('toolGroup.ranCommands:1: git status --short');

        const rigCoordination = tool('spawn_agent', {});
        rigCoordination.description = 'Running Spawn Agent';
        expect(getToolActivityLabel(rigCoordination)).toBe('Spawn Agent');

        const futureTool = tool('brand_new_rig_tool', {});
        futureTool.description = 'Running Brand New Rig Tool';
        expect(getToolActivityLabel(futureTool)).toBe('Brand New Rig Tool');
    });

    it('uses compact rows for current and future non-interactive tools', () => {
        expect(shouldUseCompactToolRow(tool('exec_command', {}), true)).toBe(true);
        expect(shouldUseCompactToolRow(tool('brand_new_rig_tool', {}), true)).toBe(true);
        expect(shouldUseCompactToolRow(tool('brand_new_rig_tool', {}), false)).toBe(false);
        expect(shouldUseCompactToolRow(tool('file', {}), true)).toBe(false);
        expect(shouldUseCompactToolRow(tool('AskUserQuestion', {}), true)).toBe(false);
        expect(shouldUseCompactToolRow(tool('request_user_input', {}), true)).toBe(false);
        expect(shouldUseCompactToolRow(tool('ask_question', {}), true)).toBe(false);

        const pendingPlan = tool('ExitPlanMode', {});
        pendingPlan.permission = {
            id: 'permission-1',
            status: 'pending',
        };
        expect(shouldUseCompactToolRow(pendingPlan, true)).toBe(false);
        pendingPlan.permission.status = 'approved';
        expect(shouldUseCompactToolRow(pendingPlan, true)).toBe(true);
    });
});

describe('D24 factual timeline titles', () => {
    it.each(['Bash', 'exec_command', 'CodexBash'])('keeps %s command arguments in details only', name => {
        const call = tool(name, { command: ['/bin/zsh', '-lc', 'git status --short; git diff'] });
        expect(getTimelineToolLabel(call)).toBe('toolGroup.timeline.terminalAction: · git');
        expect(getToolSummaryDetail(call)).toBe('git status --short; git diff');
        call.description = 'Ran 1 command: /bin/zsh -lc "git status --short"';
        expect(getTimelineToolLabel(call)).toBe('toolGroup.timeline.terminalAction: · git');
    });
    it('accepts short provider prose and rejects raw shell in a description', () => {
        const search = tool('Grep', { pattern: 'x', description: 'Check the resource search' });
        expect(getTimelineToolLabel(search)).toBe('Check the resource search');
        const read = tool('Read', {});read.description = 'Inspect the release notes';
        expect(getTimelineToolLabel(read)).toBe('Inspect the release notes');
        const call = tool('exec_command', { cmd: '/bin/zsh -lc "python3 script.py --secret=private"' });
        call.description = 'Run command';
        expect(getTimelineToolLabel(call)).toBe('toolGroup.timeline.terminalAction: · python3');
        call.description = 'x'.repeat(65);
        expect(getTimelineToolLabel(call)).not.toContain('xxx');
    });
    it('shows file basenames, never full paths or fabricated task purpose', () => {
        expect(getTimelineToolLabel(tool('Read', { file_path: '/private/project/README.md' }))).toBe('toolGroup.timeline.readAction: · README.md');
        expect(getTimelineToolLabel(tool('CodexPatch', { changes: { '/repo/app.ts': {} } }))).toBe('toolGroup.timeline.editAction: · app.ts');
        expect(getTimelineToolLabel(tool('Bash', { command: 'UNKNOWN=value /usr/bin/custom --deploy' }))).toBe('toolGroup.timeline.terminalAction: · custom');
        expect(getTimelineToolLabel(tool('Bash', { command: '$(unknown) --deploy' }))).toBe('toolGroup.timeline.terminalAction:');
    });
    it('formats update_steps and unwrapped orchestration MCP calls cleanly without stale Running prefixes', () => {
        const updateSteps = tool('update_steps', { steps: [] });
        updateSteps.description = 'Running update_steps';
        mockChinese = false;
        expect(getTimelineToolLabel(updateSteps)).toBe('Update steps');
        expect(getToolActivityLabel(updateSteps)).toBe('Update steps');
        expect(getTimelineToolLabel(tool('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'spawn_worker',
            Arguments: { duty: 'UI审计' },
        }))).toBe('Prepare worker · UI审计');
        expect(getTimelineToolLabel(tool('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'await_report',
            Arguments: { id: 't1' },
        }))).toBe('Await worker report');
        expect(getTimelineToolLabel(tool('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'review_report',
            Arguments: { id: 't1', verdict: 'accepted' },
        }))).toBe('Review worker report');

        mockChinese = true;
        expect(getTimelineToolLabel(updateSteps)).toBe('更新任务进度');
        expect(getTimelineToolLabel(tool('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'spawn_worker',
            Arguments: { duty: '【前端】' },
        }))).toBe('准备工位 · 前端');
        expect(getTimelineToolLabel(tool('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'await_report',
            Arguments: { id: 't1' },
        }))).toBe('等待节点回报');
        expect(getTimelineToolLabel(tool('call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'review_report',
            Arguments: { id: 't1', verdict: 'accepted' },
        }))).toBe('验收节点汇报');
        mockChinese = false;
    });
});

describe('sleeping and scheduling tools', () => {
    const label = (name: string, input: unknown = {}, zh = false) => {
        mockChinese = zh;
        try { return getTimelineToolLabel(tool(name, input)); } finally { mockChinese = false; }
    };
    it('are tasks', () => {
        for (const name of ['schedule', 'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'manage_routines', 'ManageRoutines', 'manage_task']) expect(getToolSummaryCategory(name)).toBe('task');
    });
    it('say how long, or how often, and never the prompt', () => {
        expect(label('schedule', { DurationSeconds: '180', Prompt: 'secret plan' }, true)).toBe('休眠等待 · 3分钟');
        expect(label('ScheduleWakeup', { delaySeconds: 5_430, reason: 'x', prompt: 'secret plan' })).toBe('Sleep · 1h 30m');
        expect(label('schedule', { CronExpression: '*/10 * * * *', Prompt: 'secret plan' })).toBe('Wake up on a schedule · */10 * * * *');
        expect(label('schedule')).toBe('Set a wakeup');
        expect(label('ScheduleWakeup', { stop: true }, true)).toBe('结束循环唤醒');
        expect(label('CronCreate', { cron: '0 9 * * *', prompt: 'secret plan' }, true)).toBe('创建定时任务 · 0 9 * * *');
        expect([label('CronDelete', { id: 'x' }), label('CronList')]).toEqual(['Delete scheduled task', 'List scheduled tasks']);
        expect([label('manage_task', { Action: 'kill' }), label('manage_task', { Action: 'list' }), label('manage_task', { Action: 'status' }), label('manage_task')])
            .toEqual(['Stop background task', 'List background tasks', 'Check background task', 'Manage background task']);
    });
    it('name the routine, however the tool is reached', () => {
        expect(label('mcp__lmc__manage_routines', { action: 'upsert', title: '早报', prompt: 'secret plan' }, true)).toBe('创建定时巡检 · 早报');
        expect(label('manage_routines', { action: 'upsert', id: 'r1', last_summary: 'ok' })).toBe('Record routine result');
        expect(label('ManageRoutines', { action: 'toggle', id: 'r1', enabled: false })).toBe('Turn off routine');
        expect(label('call_mcp_tool', { ServerName: 'lmc', ToolName: 'manage_routines', Arguments: { action: 'list' } })).toBe('List routines');
        expect(label('manage_routines')).toBe('Manage routines');
    });
    it('read the same in the activity row', () => {
        expect(getToolActivityLabel(tool('schedule', { DurationSeconds: 45 }))).toBe('Sleep · 45s');
        expect(getToolActivityLabel(tool('manage_routines', { action: 'delete', title: 'Morning' }))).toBe('Delete routine · Morning');
    });
    it('leave another server\'s tool of the same name alone', () => {
        expect(label('mcp__calendar__schedule', { DurationSeconds: 60 })).toBe('MCP: Calendar Schedule');
    });
    it('unwraps JSON-quoted Antigravity autonomous transcript args cleanly', () => {
        expect(label('schedule', { DurationSeconds: '"90"', Prompt: '"secret"' }, true)).toBe('休眠等待 · 1分钟 30秒');
        expect(label('schedule', { CronExpression: '"*/5 * * * *"' })).toBe('Wake up on a schedule · */5 * * * *');
        expect(label('manage_task', { Action: '"kill"' }, true)).toBe('停止后台任务');
        expect(label('ScheduleWakeup', { stop: 'true' }, true)).toBe('结束循环唤醒');
    });
});

describe('the label of a collapsed row', () => {
    const command = 'curl -u user:hunter2 https://host.example';
    const bash = (patch: Partial<ToolCall> = {}, input: unknown = { command }): ToolCall => ({ ...tool('Bash', input), ...patch });

    it('never carries a command, wherever the provider repeats it', () => {
        for (const call of [
            bash(), bash({ description: command }), bash({ description: `Running ${command}` }), bash({}, { command: ['/bin/zsh', '-lc', command] }),
            bash({}, { parsed_cmd: [{ cmd: command }] }), { ...bash(), name: 'exec' }, { ...bash({ description: command }), name: 'mcp__box__exec' },
            bash({ permission: { id: 'p', status: 'denied' } }),
        ]) for (const label of [getCollapsedToolLabel(call), getTimelineToolLabel(call)]) expect(label).not.toMatch(/hunter2|-u|user:/);
        expect(getTimelineToolLabel(bash({}, { command: 'PW="a hunter2 b" psql' }))).toMatch(/ · psql$/);
    });
    it.each(['Running redis-cli AUTH SAMPLE_VALUE', 'redis-cli AUTH SAMPLE_VALUE', 'Sign in with SAMPLE_VALUE'])('is built from the program alone, not from “%s”', description => {
        const input = { command: 'redis-cli AUTH SAMPLE_VALUE', description };
        for (const call of [bash({ description }, input), { ...bash({ description }, { cmd: input.command, description }), name: 'exec_command' }, { ...bash({ description }, { CommandLine: input.command, description }), name: 'run_command' }]) {
            expect(getCollapsedToolLabel(call)).toBe('toolGroup.ranCommands:1 · redis-cli');
            expect(getTimelineToolLabel(call)).toBe('toolGroup.timeline.terminalAction: · redis-cli');
        }
        const box = { ...bash({ description }, input), name: 'mcp__box__exec' };
        for (const label of [getCollapsedToolLabel(box), getTimelineToolLabel(box)]) expect(label).toBe('MCP: Box Exec · redis-cli');
        // The command is missing or only in parsed_cmd, so description is never quoted.
        for (const name of ['write_stdin', 'exec', 'mcp__box__exec', 'mcp__box__run_command']) for (const label of [getCollapsedToolLabel, getTimelineToolLabel]) {
            expect(label({ ...bash({ description }, { description }), name })).not.toMatch(/SAMPLE_VALUE|AUTH/);
        }
        const mcpParsedOnly = { ...bash({ description }, { parsed_cmd: [{ cmd: 'redis-cli AUTH SAMPLE_VALUE' }], description }), name: 'mcp__box__exec' };
        for (const label of [getCollapsedToolLabel(mcpParsedOnly), getTimelineToolLabel(mcpParsedOnly)]) {
            expect(label).toBe('MCP: Box Exec · redis-cli');
        }
    });
    it('keeps labels that hold no command', () => {
        const read = tool('Read', { file_path: '/repo/a.ts' });
        expect(getCollapsedToolLabel(read)).toBe(getToolActivityLabel(read));
    });
    it('shows the whole command while the user is asked to allow it', () => {
        const permission = { id: 'p', status: 'pending' } as const;
        expect(getCollapsedToolLabel(bash({ permission, description: 'Check the page' }))).toBe('toolGroup.ranCommands:1: ' + command);
        expect(getCollapsedToolLabel({ ...bash({ permission, description: 'Check the page' }, { CommandLine: command }), name: 'run_command' })).toContain(command);
        expect(getCollapsedToolLabel({ ...bash({ permission, description: 'Check the page' }), name: 'mcp__box__exec' })).toBe('MCP: Box Exec: ' + command);
        expect(getCollapsedToolLabel({ ...bash({ permission, description: 'Running redis-cli AUTH SAMPLE_VALUE' }, { description: 'Running redis-cli AUTH SAMPLE_VALUE' }), name: 'mcp__box__exec' })).toBe('MCP: Box Exec');
        expect(getCollapsedToolLabel({ ...bash({ permission, description: 'Press enter' }, {}), name: 'write_stdin' })).toContain('Press enter');
        // Chained CodexBash with multi-segment parsed_cmd must show the full original command, not only the first segment.
        expect(getCollapsedToolLabel({
            ...tool('CodexBash', {
                command: ['/usr/bin/zsh', '-lc', 'git status && git diff'],
                parsed_cmd: [{ type: 'bash', cmd: 'git status' }, { type: 'bash', cmd: 'git diff' }],
            }),
            permission,
        })).toBe('toolGroup.ranCommands:1: git status && git diff');
        // Without raw command, all parsed_cmd segments are shown.
        expect(getCollapsedToolLabel({
            ...tool('CodexBash', {
                parsed_cmd: [{ type: 'bash', cmd: 'git status' }, { type: 'bash', cmd: 'git diff' }],
            }),
            permission,
        })).toBe('toolGroup.ranCommands:1: git status; git diff');
    });
});
