import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import {
    formatWorkerCompactToolCount,
    formatWorkerElapsed,
    formatWorkerLiveVoice,
    formatWorkerToolSummary,
    resolveWorkerDeskIdentity,
    sliceWorkerMessagesForTask,
    type WorkerTaskActivitySlice,
} from './inlineWorkerActivity';

function emptyActivity(overrides: Partial<WorkerTaskActivitySlice> = {}): WorkerTaskActivitySlice {
    return {
        reasoning: [],
        tools: [],
        replies: [],
        toolCounts: { total: 0, editedFiles: 0, commandsRun: 0 },
        firstActivityAt: null,
        lastActivityAt: null,
        ...overrides,
    };
}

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

    it('formats concise Chinese and English tool summaries, compact tool counts, and elapsed durations', () => {
        expect(formatWorkerToolSummary({ total: 2, editedFiles: 2, commandsRun: 1 }, true)).toBe('已使用 2 个工具、已编辑 2 个文件并已运行 1 条命令');
        expect(formatWorkerToolSummary({ total: 3, editedFiles: 0, commandsRun: 0 }, true)).toBe('已使用 3 个工具');
        expect(formatWorkerToolSummary({ total: 2, editedFiles: 1, commandsRun: 1 }, false)).toBe('2 tools · 1 edit · 1 cmd');
        expect(formatWorkerCompactToolCount({ total: 0 }, true)).toBeNull();
        expect(formatWorkerCompactToolCount({ total: 124 }, true)).toBe('124 工具');
        expect(formatWorkerCompactToolCount({ total: 1 }, false)).toBe('1 tool');
        expect(formatWorkerCompactToolCount({ total: 124 }, false)).toBe('124 tools');
        expect(formatWorkerElapsed(30_000, true)).toBe('30秒');
        expect(formatWorkerElapsed(438_000, true)).toBe('7分18秒');
        expect(formatWorkerElapsed(438_000, false)).toBe('7m18s');
        expect(formatWorkerElapsed(125_000, true)).toBe('2分5秒');
        expect(formatWorkerElapsed(125_000, false)).toBe('2m5s');
    });

    it('resolves semantic role palettes, clean duty labels, and monograms in light and dark themes', () => {
        const uiLight = resolveWorkerDeskIdentity('【前端】工位卡片', '前端', false);
        expect(uiLight).toMatchObject({ dutyLabel: '前端', monogram: '前', accent: '#2563EB' });

        const uiDark = resolveWorkerDeskIdentity('frontend worker', null, true);
        expect(uiDark).toMatchObject({ dutyLabel: 'frontend worker', monogram: 'F', accent: '#60A5FA' });

        const backendLight = resolveWorkerDeskIdentity('【后端CLI】命令调度', null, false);
        expect(backendLight).toMatchObject({ dutyLabel: '后端CLI', monogram: '后', accent: '#059669' });

        const backendDark = resolveWorkerDeskIdentity('Server Worker', '服务端', true);
        expect(backendDark).toMatchObject({ dutyLabel: '服务端', monogram: '服', accent: '#34D399' });

        const reviewLight = resolveWorkerDeskIdentity('【评审】前端代码复核', '评审', false);
        expect(reviewLight).toMatchObject({ dutyLabel: '评审', monogram: '评', accent: '#7C3AED' });

        const reviewDark = resolveWorkerDeskIdentity('[Audit] Security Check', undefined, true);
        expect(reviewDark).toMatchObject({ dutyLabel: 'Audit', monogram: 'A', accent: '#A78BFA' });

        const visualLight = resolveWorkerDeskIdentity('【视觉】动效优化', '视觉', false);
        expect(visualLight).toMatchObject({ dutyLabel: '视觉', monogram: '视', accent: '#0D9488' });

        const syncDark = resolveWorkerDeskIdentity('【开源同步】发版任务', null, true);
        expect(syncDark).toMatchObject({ dutyLabel: '开源同步', monogram: '开', accent: '#2DD4BF' });

        // Deterministic fallback for unmatched labels
        const fallbackA = resolveWorkerDeskIdentity('数据分析员', null, false);
        const fallbackB = resolveWorkerDeskIdentity('数据分析员', null, false);
        expect(fallbackA).toEqual(fallbackB);
        expect(fallbackA.monogram).toBe('数');

        const blank = resolveWorkerDeskIdentity('', '', false);
        expect(blank.dutyLabel).toBe('Worker');
        expect(blank.monogram).toBe('W');
    });

    it('formats natural live worker voice across working tools, replies, and lifecycle states', () => {
        // Running tools (edit / read / command / search / fallback)
        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                tools: [{ id: '1', name: 'edit_file', state: 'running', detail: 'OrchestrationCards.tsx' }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: true,
        })).toBe('正在修改 OrchestrationCards.tsx…');

        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                tools: [{ id: '1', name: 'read_file', state: 'running', detail: 'theme.css' }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: false,
        })).toBe('Reading theme.css…');

        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                tools: [{ id: '1', name: 'Bash', state: 'running', detail: 'npx vitest run' }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: true,
        })).toBe('正在运行 npx vitest run…');

        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                tools: [{ id: '1', name: 'grep_search', state: 'running', detail: 'lmcWorkerOrbit' }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: true,
        })).toBe('正在检索 lmcWorkerOrbit…');

        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                tools: [{ id: '1', name: 'figma_get_node', state: 'running', detail: 'HeroCard' }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: true,
        })).toBe('正在调用 figma_get_node · HeroCard…');

        // Working with latest reply (strips markdown & trims <= 76 chars)
        const longReply = '## Progress\n- **Done** updating the orbital comet animation and verified reduced-motion fallback behavior across browsers and devices';
        const replyVoice = formatWorkerLiveVoice({
            activity: emptyActivity({
                replies: [{ id: 'r1', text: longReply, createdAt: 100 }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: false,
        });
        expect(replyVoice).toBe('Progress');

        const truncatedReply = formatWorkerLiveVoice({
            activity: emptyActivity({
                replies: [{ id: 'r2', text: '这是一个非常长非常长的工位进度播报文本用于验证超过七十六个字符长度限制时能够自动截断并追加省略号保持单行工整显示不会撑破卡片布局而且清晰可读并且继续补充足够多的中文内容确保超过上限', createdAt: 100 }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: true,
        });
        expect(truncatedReply.length).toBe(76);
        expect(truncatedReply.endsWith('…')).toBe(true);

        // Working with latest completed tool and no reply
        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                tools: [{ id: '1', name: 'edit_file', state: 'completed', detail: 'theme.css' }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: true,
        })).toBe('刚完成 修改 theme.css，正在推进下一步…');

        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                tools: [{ id: '1', name: 'Bash', state: 'completed', detail: 'tsc --noEmit' }],
            }),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: false,
        })).toBe('Finished running tsc --noEmit, moving to the next step…');

        // Working fresh with no tools or replies yet
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: true,
        })).toBe('工位已就绪，正在理解任务并着手处理…');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: false,
        })).toBe('At the desk — analyzing the task…');

        // Terminal & exception states
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: false,
            boardState: 'rejected',
            isZh: true,
        })).toBe('中枢退回，需要按意见调整');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: false,
            boardState: 'blocked',
            isZh: false,
        })).toBe('Blocked — needs attention');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: false,
            boardState: 'failed',
            isZh: true,
        })).toBe('任务执行失败，请查看详情');

        // Accepted / archived / done — always concise localized status (never dumps raw prompt/reply)
        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                replies: [{ id: 'r3', text: 'Raw English reply text that should not leak', createdAt: 200 }],
            }),
            isWorking: false,
            isArchived: false,
            boardState: 'accepted',
            isZh: true,
        })).toBe('任务已完成并通过验收');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: true,
            boardState: 'accepted',
            isZh: true,
        })).toBe('任务已完成并验收归档');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity({
                replies: [{ id: 'r3', text: 'Raw reply', createdAt: 200 }],
            }),
            isWorking: false,
            isArchived: true,
            boardState: 'done',
            isZh: true,
        })).toBe('任务已完成并归档');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: false,
            boardState: 'done',
            isZh: false,
        })).toBe('Ready for Hub review');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: true,
            boardState: undefined,
            goalPreview: 'Overhaul the Living Desk inline worker card...',
            isZh: true,
        })).toBe('工位已归档');

        // Dispatched fallback — never dumps raw goal prompt text
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: false,
            boardState: 'dispatched',
            goalPreview: 'Upgrade Living Desk UI',
            isZh: false,
        })).toBe('Task dispatched — waiting for worker…');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: false,
            boardState: 'dispatched',
            goalPreview: '',
            isZh: true,
        })).toBe('已接收任务，等待工位响应…');

        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isStopped: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: true,
        })).toBe('已停止，未提交汇报');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isStopped: true,
            isArchived: false,
            boardState: 'dispatched',
            isZh: false,
        })).toBe('Stopped before reporting');

        // Structured report summary surfaces cleanly on Row 2 once reported
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: true,
            boardState: 'accepted',
            reportSummary: '已完成 TurnTimeline 内联挂载核验，liveSteps 6/6 全过',
            isZh: true,
        })).toBe('已完成 TurnTimeline 内联挂载核验，liveSteps 6/6 全过');
        expect(formatWorkerLiveVoice({
            activity: emptyActivity(),
            isWorking: false,
            isArchived: false,
            boardState: 'blocked',
            reportSummary: 'Quota exhausted until 14:00',
            isZh: false,
        })).toBe('Blocked: Quota exhausted until 14:00');
    });
});
