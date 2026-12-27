import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { canPredictComposerInput, continuePrediction, predictComposerInput, resolvePredictionKey } from './composerInputPrediction';

let at = 0;
const base = () => ({ id: `m${++at}`, localId: null, createdAt: at });
const user = (text: string): Message => ({ kind: 'user-text', ...base(), text });
const agent = (text: string, extra = {}): Message => ({ kind: 'agent-text', ...base(), text, ...extra });
const tool = (name: string, input: any = {}, state: 'running' | 'completed' | 'error' = 'completed', extra = {}): Message => ({ kind: 'tool-call', ...base(), children: [], tool: { name, input, state, createdAt: at, startedAt: at, completedAt: at, description: null, ...extra } });
/** The store keeps the newest first. */
const after = (...messages: Message[]) => predictComposerInput([...messages].reverse());
const said = (reply: string, asked = '看一下') => after(user(asked), agent(reply))?.text ?? null;

describe('what the user may answer next', () => {
    it('takes up an offer in the words of the offer', () => {
        expect(said('改好了。\n\n**要不要我再帮你把这部分优化一下？**')).toBe('好，再帮我把这部分优化一下');
        expect(said('第一步完成。需要我继续实现第二步吗？')).toBe('好，继续实现第二步');
        expect(said('要我先改接口，还是先改页面？')).toBe('好，先改接口');
        expect(said('如果需要，我可以把结果导出成表格。')).toBe('好，把结果导出成表格');
        expect(said('方案如上，确认后我就开始。')).toBe('可以，开始吧');
        expect(said('Done. Would you like me to update your docs as well?', 'fix it')).toBe('Yes, please update my docs as well');
        expect(said("If you'd like, I can add a regression test.", 'fix it')).toBe('Yes, please add a regression test');
        expect(said('Ready to proceed?', 'fix it')).toBe('Yes, go ahead');
    });

    it('never makes a destructive offer one key away', () => {
        expect(said('需要我删除这些旧表吗？')).toBeNull();
        expect(said('Do you want me to force-push the branch?', 'fix it')).toBeNull();
        expect(said('下一步：\n1. 清空缓存目录')).toBeNull();
    });

    it('picks the recommended option, and asks for the reason when none is marked', () => {
        expect(said('有两种做法：\nA. 复用现有组件（推荐）\nB. 重写一个\n\n你倾向哪个？')).toBe('选方案 A：复用现有组件');
        expect(said('两种做法：\n1. 缓存\n2. 队列\n\n选哪个？')).toBe('按你推荐的方案来，并说明理由');
        expect(said('Options:\n1. Cache it\n2. Queue it (recommended)\n\nWhich one would you prefer?', 'speed it up')).toBe('Go with option 2: Queue it');
    });

    it('goes on with the first of the next steps, or with a plan', () => {
        expect(said('已完成。\n\n## 下一步建议\n1. **补齐移动端适配**：窄屏还会溢出\n2. 更新文档')).toBe('继续下一步：补齐移动端适配');
        expect(said('All set.\n\nNext steps:\n- Wire the settings page\n- Write docs', 'go')).toBe('Go ahead with the next step: Wire the settings page');
        expect(said('## 实施方案\n1. 抽出模型\n2. 接入页面\n3. 补测试')).toBe('方案可以，按这个开始实现');
        expect(said('## Implementation plan\n1. Extract the model\n2. Wire it', 'how?')).toBe('The plan looks good, go ahead and implement it');
    });

    it('follows what the tools did: edits, tests, and an edit after the tests', () => {
        const edit = () => tool('Edit', { file_path: 'a.ts' });
        const test = (state: 'completed' | 'error' = 'completed') => tool('Bash', { command: 'pnpm test' }, state);
        expect(after(user('修一下'), edit(), agent('已修改。'))).toMatchObject({ rule: 'test-edits' });
        expect(after(user('修一下'), edit(), test(), agent('已修改，测试通过。'))).toMatchObject({ rule: 'wrap-up' });
        expect(after(user('修一下'), test(), edit(), agent('已修改。'))).toMatchObject({ rule: 'test-edits' });
        expect(after(user('fix it'), edit(), test('error'), agent('Changed.'))).toMatchObject({ rule: 'failed-tests', text: 'Fix the failing tests, then run them again' });
    });

    it('asks for the fix after a diagnosis, and for a summary after a report', () => {
        expect(after(user('为什么报错'), agent('根因是缓存键没有带上版本号。'))).toMatchObject({ rule: 'fix-cause' });
        expect(after(user('why?'), agent('The root cause is a stale cache key.'))).toMatchObject({ rule: 'fix-cause', text: 'Fix this root cause and add a regression test' });
        expect(after(user('写份报告'), agent(`# 调研报告\n## 结论\n${'内容。'.repeat(120)}\n## 细节\n内容`))).toMatchObject({ rule: 'share-report' });
    });

    it('says nothing when there is nothing to say', () => {
        for (const reply of ['好的。', '现在是下午三点。', 'You are welcome!', '```ts\n// 需要我继续吗？\n```', '你好，有什么可以帮你？']) expect(said(reply), reply).toBeNull();
        expect(predictComposerInput([])).toBeNull();
    });

    it('waits for a finished reply', () => {
        const offer = () => agent('需要我继续吗？');
        expect(after(user('a'), offer(), user('继续'))).toBeNull();
        expect(after(user('a'), offer(), tool('Bash', { command: 'ls' }))).toBeNull();
        expect(after(user('a'), tool('Bash', {}, 'running'), offer())).toBeNull();
        expect(after(user('a'), tool('Bash', {}, 'completed', { permission: { id: 'p', status: 'pending' } }), offer())).toBeNull();
        // Thought is not a reply, and the order the list comes in does not matter.
        const reply = offer();
        expect(after(user('a'), reply, agent('让我想想', { isThinking: true }))).toMatchObject({ turnId: reply.id });
        expect(predictComposerInput([user('a'), agent('需要我继续补测试吗？')])?.text).toBe('好，继续补测试');
    });

    it('keeps to one line of thought', () => {
        const long = said(`需要我${'继续整理这一部分的内容'.repeat(12)}吗？`)!;
        expect(long).toBe('好，就按你说的做');
    });
});

describe('when it is offered at all', () => {
    it('only while the chat is idle, may be written to, and the setting is on', () => {
        const idle = { enabled: true, state: 'waiting', canSend: true, busy: false } as const;
        expect(canPredictComposerInput(idle)).toBe(true);
        for (const state of ['thinking', 'permission_required', 'input_required', 'disconnected'] as const) expect(canPredictComposerInput({ ...idle, state })).toBe(false);
        for (const change of [{ enabled: false }, { canSend: false }, { busy: true }]) expect(canPredictComposerInput({ ...idle, ...change })).toBe(false);
    });
});

describe('typing towards it', () => {
    it('shows what is left while the words still lead there', () => {
        expect(continuePrediction('好，继续补测试', '')).toBe('好，继续补测试');
        expect(continuePrediction('好，继续补测试', '好，继续')).toBe('补测试');
        expect(continuePrediction('好，继续补测试', '继续')).toBe('补测试');
        expect(continuePrediction('Yes, please add a test', 'add')).toBe(' a test');
        expect(continuePrediction('Run the tests', 'run THE')).toBe(' tests');
        for (const typed of ['不', '好，继续补测试', '好，继续补测试。', ' ']) expect(continuePrediction('好，继续补测试', typed)).toBeNull();
        expect(continuePrediction(null, '')).toBeNull();
    });

    it('gives Tab, Right at the end, and Escape their meaning, and no other key', () => {
        const input = { prediction: 'Run the tests', text: 'Run', selection: { start: 3, end: 3 }, menuOpen: false };
        const press = (key: string, change = {}, modifiers = {}) => resolvePredictionKey({ key, ...modifiers }, { ...input, ...change });
        expect([press('Tab'), press('ArrowRight'), press('Escape')]).toEqual(['accept', 'accept', 'dismiss']);
        expect(press('ArrowRight', { selection: { start: 1, end: 1 } })).toBeNull();
        expect(press('ArrowRight', { selection: { start: 0, end: 3 } })).toBeNull();
        expect([press('Enter'), press('ArrowLeft')]).toEqual([null, null]);
        for (const key of ['Tab', 'Escape', 'ArrowRight']) {
            expect(press(key, { menuOpen: true })).toBeNull();
            expect(press(key, { text: 'Stop', selection: { start: 4, end: 4 } })).toBeNull();
        }
        expect(press('Tab', {}, { shiftKey: true })).toBeNull();
    });
});
