import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { isThinkingMessage, isThinkingPermission, thinkingCollapsedStatus, thinkingPreview, thinkingText } from './thinkingSegments';

const says = (text: string, isThinking = true): Message => ({ kind: 'agent-text', id: 'a', localId: null, createdAt: 1, text, isThinking });
const tool = (name: string, input: unknown, result?: unknown): Message => ({
    kind: 'tool-call', id: 't', localId: null, createdAt: 1, children: [],
    tool: { name, state: 'completed', input, result, createdAt: 1, startedAt: 1, completedAt: 2, description: null },
} as Message);

describe('thinking segments', () => {
    it('recognises streamed thinking and every reasoning tool, and nothing else', () => {
        expect(isThinkingMessage(says('*x*'))).toBe(true);
        for (const name of ['CodexReasoning', 'GeminiReasoning', 'thinking', 'think']) expect(isThinkingMessage(tool(name, {}))).toBe(true);
        expect(isThinkingMessage(says('answer', false))).toBe(false);
        expect(isThinkingMessage(tool('Bash', {}))).toBe(false);
    });

    it.each(['CodexReasoning', 'GeminiReasoning', 'thinking', 'think'])('leaves a %s call with an open or refused decision to the tool view', (name) => {
        const asking = (status: string) => {
            const message = tool(name, {}, { content: 'Plan' }) as any;
            return { ...message, tool: { ...message.tool, permission: { id: 'p', status } } };
        };
        for (const status of ['pending', 'denied', 'canceled']) {
            expect([isThinkingMessage(asking(status)), isThinkingPermission(asking(status).tool)], status).toEqual([false, true]);
        }
        expect([isThinkingMessage(asking('approved')), isThinkingPermission(asking('approved').tool)]).toEqual([true, false]);
        expect(isThinkingPermission({ ...asking('pending').tool, name: 'Bash' })).toBe(false);
    });

    it.each([['*Plan*', 'Plan'], ['**', '']])('reads the text of %j once per message', (stored, expected) => {
        let reads = 0;
        const message = { ...says(''), get text() { reads++; return stored; } } as Message;
        expect([thinkingText(message), thinkingText(message), thinkingText(message)]).toEqual([expected, expected, expected]);
        expect(reads).toBe(1);
        // A replaced message is a new one.
        expect(thinkingText(says('*Changed*'))).toBe('Changed');
    });

    it('unwraps the stored asterisks once and leaves reasoning markdown alone', () => {
        expect(thinkingText(says('*Plan the change*'))).toBe('Plan the change');
        expect(thinkingText(says('***Plan** the change*'))).toBe('**Plan** the change');
        expect(thinkingText(says('**'))).toBe('');
        expect(thinkingText(tool('CodexReasoning', { title: 'Plan' }, { content: '**Plan**\n\nbody' }))).toBe('**Plan**\n\nbody');
        expect(thinkingText(tool('CodexReasoning', { title: 'Plan' }))).toBe('Plan');
        expect(thinkingText(tool('think', { title: 'Internal' }))).toBe('');
    });

    it('previews the whole opening line of the newest thought', () => {
        const long = 'Evaluating whether the worker restarts. '.repeat(20).trim();
        expect(thinkingPreview(['First thought', `${long}\nSecond line`])).toBe(long);
        expect(thinkingPreview(['Older', '\n## **Checking** the `config`\n\nbody'])).toBe('Checking the config');
        expect(thinkingPreview(['1. Read the file'])).toBe('Read the file');
        expect(thinkingPreview(['```ts\n```\n先看配置，再决定。'])).toBe('先看配置，再决定。');
        expect(thinkingPreview(['Kept', '---'])).toBe('Kept');
        expect(thinkingPreview([])).toBe('');
    });
});

describe('the folded status line', () => {
    const zh = (segment: string | string[], active = true) => thinkingCollapsedStatus([segment].flat(), { active, isZh: true });
    const en = (segment: string, active = true) => thinkingCollapsedStatus([segment], { active, isZh: false });

    it.each([
        ['Let me read the config and look at the loader.', '正在查阅相关内容', '已看过相关内容'],
        ['Why does this fail? The error points at the cache.', '正在分析问题原因', '已梳理问题原因'],
        ['I should consider the design options before deciding.', '正在梳理思路与方案', '已理清思路与方案'],
        ['Now implement the helper and update the caller.', '正在推敲具体改动', '已理清具体改动'],
        ['Run the tests again and verify the lint output.', '正在核对关键细节', '已梳理核对要点'],
        ['Time to summarize this for the final message.', '正在组织答复内容', '已整理答复要点'],
        ['Hmm, interesting.', '正在思考', '已完成思考'],
    ])('names %j in Chinese, running and settled', (thought, running, settled) => {
        expect([zh(thought), zh(thought, false)]).toEqual([running, settled]);
    });

    it('never lets another language through to a Chinese interface', () => {
        for (const thought of [
            'Evaluating the next step.', '**Checking `SAMPLE_VALUE`**\n\nbody', '```ts\nconst a = 1;\n```', 'The user said 「继续推进发布」 so I should continue',
            'npm run build && ls -la', '設定ファイルを確認してください', 'Проверяю настройки', 'x',
        ]) {
            for (const active of [true, false]) expect(zh(thought, active), thought).toMatch(/^[\p{Script=Han}]+$/u);
        }
    });

    it('lets Chinese prose speak for itself, identifiers included', () => {
        expect(zh('## **先看** `useSample.ts` 的合并逻辑\n\n再改')).toBe('先看 useSample.ts 的合并逻辑');
        expect(zh('Checking.\n先确认 API 返回的字段。')).toBe('先确认 API 返回的字段。');
        expect(zh(['先读配置文件。', 'Now run the tests.'])).toBe('正在核对关键细节');
    });

    it.each([
        'User asks「继续推进发布」', 'User asks「继续推进发', 'The user said “修一下”', 'The user said “把这个页面修一下吧”', 'Checking 思考过程 layout', 'Check 思考过程的布局',
        '「继续推进发布」is what they want', '继续推进发布 is requested', '"继续推进发布" means ship it', '先看配置，then check 思考过程的布局', 'Prüfe 思考过程的布局', "User's request: 继续推进发布",
    ])('does not take %j for Chinese prose', (thought) => {
        for (const active of [true, false]) expect(zh(thought, active)).toMatch(/^(?:正在|已)[\p{Script=Han}]+$/u);
    });

    it.each([
        '正在排查 ThinkingCard 宽度对齐问题', '检查 packages/lmc-app/sources 渲染逻辑', 'ThinkingCard 的宽度需要重新对齐', 'React 组件需要避免重复渲染',
        '用户说「continue the release」，需要继续推进', '用户要求“继续推进发布”，先核对版本号', '修改 chat list 的渲染逻辑，保持滚动位置', '先看 `useSample.ts`, config 两个文件的差异',
    ])('keeps %j as it is', (thought) => {
        expect(zh(thought)).toBe(thought.replace(/`/g, ''));
    });

    it('follows the newest passage of a thought', () => {
        expect(zh('Let me read the file.\n\nWhy does it fail? Find the root cause of the error.')).toBe('正在分析问题原因');
        expect(zh('Let me read the file.\n\nOkay.')).toBe('正在查阅相关内容');
    });

    it('writes traditional characters for traditional locales', () => {
        expect(thinkingCollapsedStatus(['Why does it fail?'], { active: true, isZh: true, traditional: true })).toBe('正在分析問題原因');
    });

    it('keeps the readable line elsewhere, and names a Chinese thought in English', () => {
        expect(en('**Checking** the `config`')).toBe('Checking the config');
        expect([en('先排查报错原因'), en('先排查报错原因', false)]).toEqual(['Working out the cause', 'Thought through the cause']);
        expect(en('```\ncode\n```')).toBe('Thinking');
    });
});
