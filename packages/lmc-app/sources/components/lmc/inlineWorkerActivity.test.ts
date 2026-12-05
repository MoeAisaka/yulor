import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { formatWorkerElapsed, formatWorkerToolSummary, sliceWorkerMessagesForTask } from './inlineWorkerActivity';

describe('inlineWorkerActivity', () => {
    it('slices reasoning, tools, and replies within the task window and ignores hub mail echo & report_task', () => {
        const messages: Message[] = [
            { kind: 'agent-text', id: 'old', localId: null, createdAt: 1_000, text: 'previous task output' },
            { kind: 'user-text', id: 'mail', localId: null, createdAt: 50_000, text: '[from your hub · MacMini]\n\n[task t1]' },
            { kind: 'agent-text', id: 'r1', localId: null, createdAt: 51_000, text: 'Let me inspect the route', isThinking: true },
            {
                kind: 'tool-call',
                id: 'tc1',
                localId: null,
                createdAt: 52_000,
                children: [],
                tool: { name: 'Edit', state: 'completed', input: { file_path: '/src/app.ts' }, createdAt: 52_000, startedAt: 52_000, completedAt: 52_500, description: null },
            },
            {
                kind: 'tool-call',
                id: 'tc2',
                localId: null,
                createdAt: 53_000,
                children: [],
                tool: { name: 'Bash', state: 'completed', input: { command: 'npm test' }, createdAt: 53_000, startedAt: 53_000, completedAt: 55_000, description: null },
            },
            {
                kind: 'tool-call',
                id: 'tc3',
                localId: null,
                createdAt: 56_000,
                children: [],
                tool: { name: 'mcp__lmc__report_task', state: 'completed', input: { id: 't1' }, createdAt: 56_000, startedAt: 56_000, completedAt: 56_100, description: null },
            },
            { kind: 'agent-text', id: 'a1', localId: null, createdAt: 57_000, text: 'All checks passed.' },
            { kind: 'agent-text', id: 'next', localId: null, createdAt: 90_000, text: 'next task reply' },
        ];

        const slice = sliceWorkerMessagesForTask(messages, 50_000, 80_000);
        expect(slice.reasoning.map((r) => r.text)).toEqual(['Let me inspect the route']);
        expect(slice.tools).toHaveLength(2);
        expect(slice.tools[0]).toMatchObject({ name: 'Edit', detail: 'app.ts' });
        expect(slice.tools[1]).toMatchObject({ name: 'Bash', detail: 'npm test' });
        expect(slice.toolCounts).toEqual({ total: 2, editedFiles: 1, commandsRun: 1 });
        expect(slice.replies.map((r) => r.text)).toEqual(['All checks passed.']);
    });

    it('formats concise Chinese and English tool summaries and elapsed durations', () => {
        expect(formatWorkerToolSummary({ total: 2, editedFiles: 2, commandsRun: 1 }, true)).toBe('已使用 2 个工具、已编辑 2 个文件并已运行 1 条命令');
        expect(formatWorkerToolSummary({ total: 3, editedFiles: 0, commandsRun: 0 }, true)).toBe('已使用 3 个工具');
        expect(formatWorkerToolSummary({ total: 2, editedFiles: 1, commandsRun: 1 }, false)).toBe('2 tools · 1 edit · 1 cmd');
        expect(formatWorkerElapsed(30_000, true)).toBe('30 秒');
        expect(formatWorkerElapsed(125_000, true)).toBe('2 分 5 秒');
        expect(formatWorkerElapsed(125_000, false)).toBe('2m 5s');
    });
});
