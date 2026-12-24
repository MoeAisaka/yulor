import { describe, expect, it } from 'vitest';
import type { AgentTextMessage, Message, ToolCallMessage, UserTextMessage } from '@/sync/typesMessage';
import { parseMarkdownSpans } from '@/components/markdown/parseMarkdownSpans';
import {
    buildTurnSavedFilesIndex,
    extractSavedFilesFromSpans,
    singleLinkOnlySavedFile,
} from './turnSavedFiles';

const ASSET_A = '11111111-1111-4111-8111-111111111111';
const ASSET_B = '22222222-2222-4222-8222-222222222222';
const ASSET_C = '33333333-3333-4333-8333-333333333333';
const ORIGIN = 'https://yulor.example';

function savedFileMsg(id: string, assetId: string, name: string, size = 12345, createdAt = 100): ToolCallMessage {
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt,
        tool: {
            name: 'file',
            state: 'completed',
            input: { assetId, name, size },
            createdAt,
            startedAt: createdAt,
            completedAt: createdAt,
            description: null,
        },
        children: [],
    };
}

function agentText(id: string, text: string, createdAt = 200): AgentTextMessage {
    return { kind: 'agent-text', id, localId: null, createdAt, text };
}

function userText(id: string, text: string, createdAt = 50): UserTextMessage {
    return { kind: 'user-text', id, localId: null, createdAt, text };
}

describe('turnSavedFiles (Option A attachment deduplication)', () => {
    it('absorbs top-level SavedFileCards referenced in list items or paragraphs of the same turn', () => {
        // Newest-first message order
        const messages: Message[] = [
            agentText(
                'a1',
                `已生成对照图：\n\n1. 状态总览：[overview.png](${ORIGIN}/saved-files/${ASSET_A})\n2. 导出表格：[report.xlsx](${ORIGIN}/saved-files/${ASSET_B})`,
                300,
            ),
            savedFileMsg('f2', ASSET_B, 'report.xlsx', 4096, 220),
            savedFileMsg('f1', ASSET_A, 'overview.png', 20480, 210),
            userText('u1', '生成对比图和表格', 100),
        ];

        const index = buildTurnSavedFilesIndex(messages, { origin: ORIGIN });
        expect([...index.absorbedMessageIds].sort()).toEqual(['f1', 'f2']);
        const msgMap = index.byMessageId.get('a1');
        expect(msgMap?.get(ASSET_A)).toMatchObject({ id: ASSET_A, name: 'overview.png', size: 20480 });
        expect(msgMap?.get(ASSET_B)).toMatchObject({ id: ASSET_B, name: 'report.xlsx', size: 4096 });
    });

    it('keeps unreferenced files, headings, collapsed details, intermediate work texts, and table/code mentions visible at top level', () => {
        const messages: Message[] = [
            agentText(
                'a2',
                [
                    `### [heading.png](${ORIGIN}/saved-files/${ASSET_C})`,
                    '',
                    '<details><summary>展开</summary>',
                    `[hidden.png](${ORIGIN}/saved-files/${ASSET_C})`,
                    '</details>',
                    '',
                    `| 文件 | 链接 |`,
                    `| --- | --- |`,
                    `| 表中图 | [a.png](${ORIGIN}/saved-files/${ASSET_A}) |`,
                    '',
                    '```md',
                    `[b.png](${ORIGIN}/saved-files/${ASSET_B})`,
                    '```',
                ].join('\n'),
                350,
            ),
            // Intermediate agent text that gets folded into an AgentWorkGroupItem must NOT absorb top-level cards
            agentText('a1-intermediate', `中间进展图：[a.png](${ORIGIN}/saved-files/${ASSET_A})`, 260),
            savedFileMsg('f3', ASSET_C, 'heading.png', 999, 230),
            savedFileMsg('f2', ASSET_B, 'b.png', 888, 220),
            savedFileMsg('f1', ASSET_A, 'a.png', 777, 210),
            userText('u1', '发图', 100),
        ];

        const index = buildTurnSavedFilesIndex(messages, { origin: ORIGIN });
        expect(index.absorbedMessageIds.size).toBe(0);
        expect(index.byMessageId.size).toBe(0);
    });

    it('never crosses user-turn boundaries when absorbing files', () => {
        const messages: Message[] = [
            agentText('a2', `回顾上一轮：[old.png](${ORIGIN}/saved-files/${ASSET_A})`, 400),
            userText('u2', '再看看上一轮的图', 350),
            agentText('a1', '第一轮没有在正文里放链接。', 250),
            savedFileMsg('f1', ASSET_A, 'old.png', 5120, 200),
            userText('u1', '发图', 100),
        ];

        const index = buildTurnSavedFilesIndex(messages, { origin: ORIGIN });
        expect(index.absorbedMessageIds.size).toBe(0);
    });

    it('detects standalone link-only lines vs mixed prose sentences cleanly', () => {
        const map = new Map([[ASSET_A, { id: ASSET_A, name: 'shot.png', size: 1000, messageId: 'f1' }]]);

        const linkOnly = parseMarkdownSpans(`[shot.png](${ORIGIN}/saved-files/${ASSET_A})`, false);
        expect(singleLinkOnlySavedFile(linkOnly, map, ORIGIN)?.id).toBe(ASSET_A);

        const mixed = parseMarkdownSpans(`最新预览：[shot.png](${ORIGIN}/saved-files/${ASSET_A})`, false);
        expect(singleLinkOnlySavedFile(mixed, map, ORIGIN)).toBeNull();
        expect(extractSavedFilesFromSpans(mixed, map, ORIGIN).map((m) => m.id)).toEqual([ASSET_A]);
    });
});
