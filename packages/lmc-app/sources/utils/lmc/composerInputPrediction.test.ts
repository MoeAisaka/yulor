import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import {
    canPredictComposerInput,
    continuePrediction,
    extractComposerPredictionContext,
    hasRiskyClosing,
    predictComposerInput,
    resolvePredictionKey,
    shouldAcceptPredictionOnEmptySpace,
} from './composerInputPrediction';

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
        expect(said('如需要我现在直接用新封面与新文案给您私发一条预览确认，说一声即可。')).toBe('好，用新封面与新文案给我私发一条预览确认');
        expect(said('需要的话，我可以直接帮你整理成表格，告诉我即可。')).toBe('好，帮我整理成表格');
        expect(said('要不要继续把移动端一起改了？')).toBe('好，继续把移动端一起改了');
        expect(said('需要我补一下测试覆盖率吗？')).toBe('好，补一下测试覆盖率');
        expect(said('方案如上，确认后我就开始。')).toBe('可以，开始吧');
        expect(said('Done. Would you like me to update your docs as well?', 'fix it')).toBe('Yes, please update my docs as well');
        expect(said("If you'd like, I can add a regression test.", 'fix it')).toBe('Yes, please add a regression test');
        expect(said('Ready to proceed?', 'fix it')).toBe('Yes, go ahead');
    });

    it('ignores open-ended questions, declarative conditions, and non-action phrases in offer matching', () => {
        expect(said('请问还有什么需要我帮忙的吗？')).toBeNull();
        expect(said('需要我帮你做什么吗？')).toBeNull();
        expect(said('要不要紧？')).toBeNull();
        expect(said('是否需要重启取决于你的配置？')).toBeNull();
        expect(said('What would you like me to work on next?', 'hi')).toBeNull();
    });

    it('never makes a destructive or production-release offer one key away (including multi-sentence context)', () => {
        for (const risky of [
            '需要我删除这些旧表吗？',
            '需要我移除生产库里的旧表吗？',
            '我会先删除旧的订单表。你确认后我就开始执行。',
            '我会先删除旧的订单表。\n要不要我继续？',
            '这一步会清空生产库。如果你同意，我就开始。',
            '这会删除旧数据。\n要不要继续执行？',
            '要不要把旧表删了？',
            '需要清除生产缓存吗？',
            '要不要我现在发布？',
            '现在可以上线吗？',
            '是否要部署到生产环境？',
            '有两种做法：\n1. 删除旧表\n2. 清空缓存\n\n选哪个？',
            '## 实施方案\n1. 删除旧订单表\n2. 重建索引',
            'I will drop the users table.\nShall I proceed?',
            'Do you want me to force-push the branch?',
            'Do you want me to reset the production database?',
            'Do you want me to remove the old orders table?',
            'Do you want me to remove all user records?',
            'Should I deploy this to production?',
            '下一步：\n1. 清空缓存目录',
        ]) {
            expect(said(risky, 'fix it'), risky).toBeNull();
        }
        expect(hasRiskyClosing('要不要我删除生产库里的旧订单表？')).toBe(true);
        expect(hasRiskyClosing('功能已上线，还要看别的吗？')).toBe(false);
        expect(hasRiskyClosing('这套是最强推理模型配置。')).toBe(false);
        expect(extractComposerPredictionContext([agent('要不要我删除生产库里的旧订单表？'), user('清理旧表')])).toBeNull();
    });

    it('picks the recommended option, and asks for the reason when none is marked', () => {
        expect(said('有两种做法：\nA. 复用现有组件（推荐）\nB. 重写一个\n\n你倾向哪个？')).toBe('选方案 A：复用现有组件');
        expect(said('两种做法：\n1. 缓存\n2. 队列\n\n选哪个？')).toBe('按你推荐的方案来，并说明理由');
        expect(said('Options:\n1. Cache it\n2. Queue it (recommended)\n\nWhich one would you prefer?', 'speed it up')).toBe('Go with option 2: Queue it');
        expect(said('有两种做法：\nA. 复用现有组件（推荐）\nB. 重写一个\n\n你倾向哪个？我可以先出原型。')).toBe('选方案 A：复用现有组件');
        // Completed numbered step lists containing "请选择" inside an earlier item must not trigger choice().
        expect(said('步骤记录：\n1. 打开设置\n2. 请选择语言\n完成。')).toBeNull();
    });

    it('goes on with the first of the next steps, or with a plan', () => {
        expect(said('已完成。\n\n## 下一步建议\n1. **补齐移动端适配**：窄屏还会溢出\n2. 更新文档')).toBe('继续下一步：补齐移动端适配');
        expect(said('All set.\n\nNext steps:\n- Wire the settings page\n- Write docs', 'go')).toBe('Go ahead with the next step: Wire the settings page');
        expect(said('## 实施方案\n1. 抽出模型\n2. 接入页面\n3. 补测试')).toBe('方案可以，按这个开始实现');
        expect(said('## Implementation plan\n1. Extract the model\n2. Wire it', 'how?')).toBe('The plan looks good, go ahead and implement it');
    });

    it('follows what the tools did: edits, tests, and an edit after the tests (including Antigravity tool schemas)', () => {
        const edit = () => tool('Edit', { file_path: 'a.ts' });
        const agyEdit = () => tool('edit_file', { Path: '/repo/a.ts' });
        const test = (state: 'completed' | 'error' = 'completed') => tool('Bash', { command: 'pnpm test' }, state);
        const agyTest = (state: 'completed' | 'error' = 'completed') => tool('run_command', { CommandLine: 'npx vitest run a.test.ts' }, state);
        expect(after(user('修一下'), edit(), agent('已修改。'))).toMatchObject({ rule: 'test-edits' });
        expect(after(user('修一下'), agyEdit(), agent('已修改。'))).toMatchObject({ rule: 'test-edits' });
        expect(after(user('修一下'), edit(), test(), agent('已修改，测试通过。'))).toMatchObject({ rule: 'wrap-up' });
        expect(after(user('修一下'), agyEdit(), agyTest(), agent('已修改，测试通过。'))).toMatchObject({ rule: 'wrap-up' });
        expect(after(user('修一下'), test(), edit(), agent('已修改。'))).toMatchObject({ rule: 'test-edits' });
        expect(after(user('修一下'), agyTest(), agyEdit(), agent('已修改。'))).toMatchObject({ rule: 'test-edits' });
        expect(after(user('fix it'), edit(), test('error'), agent('Changed.'))).toMatchObject({ rule: 'failed-tests', text: 'Fix the failing tests, then run them again' });
        expect(after(user('fix it'), agyEdit(), agyTest('error'), agent('Changed.'))).toMatchObject({ rule: 'failed-tests', text: 'Fix the failing tests, then run them again' });
    });

    it('offers live or staging verification after an unverified deployment, and stays quiet on failures, pre-deploy notices, or verified releases', () => {
        expect(after(user('发版'), agent('本次改动已经完成构建并上线到测试与正式双中心，容器状态正常，接口健康检查返回 200。'))).toMatchObject({
            rule: 'verify-deploy',
            text: '帮我核验一下线上实际效果',
        });
        expect(after(user('发版'), agent('本次改动已经完成构建并部署到测试环境，服务重启正常，接口健康检查返回 200。'))).toMatchObject({
            rule: 'verify-deploy',
            text: '帮我核验一下测试环境效果',
        });
        expect(after(user('发版'), agent('本次改动已经完成构建并上线到双中心，真实浏览器验证通过，全部核心链路正常。'))).toBeNull();
        expect(after(user('发版'), agent('本次构建部署失败了，镜像推送报错，目前还没有更新完成，请先排查构建日志。'))).toBeNull();
        expect(after(user('发版'), agent('线上部署完成前请不要刷新页面，目前版本仍在排队等待，尚未发布到任何节点。'))).toBeNull();
    });

    it('runs linearly without ReDoS on pathological inputs including long base64 runs', () => {
        const start = performance.now();
        expect(said('\n'.repeat(40_000) + '完成。')).toBeNull();
        expect(said('['.repeat(40_000) + '完成。')).toBeNull();
        expect(after(user('test'), tool('run_command', { CommandLine: 'tsc '.repeat(5_000) }), agent('已运行。'))).toBeNull();
        const u = user('看日志');
        const a = agent('PRIVATE KEY----- ' + 'A'.repeat(100_000));
        expect(extractComposerPredictionContext([a, u])?.turns.length).toBe(2);
        expect(performance.now() - start).toBeLessThan(150);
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
        // Thought is not a reply, trailing completed bookkeeping tools do not block prediction,
        // and the order the list comes in does not matter.
        const reply = offer();
        expect(after(user('a'), reply, agent('让我想想', { isThinking: true }))).toMatchObject({ turnId: reply.id });
        expect(after(user('a'), reply, tool('update_steps', {}))).toMatchObject({ turnId: reply.id, text: '好，继续' });
        expect(after(user('a'), reply, tool('mcp__nowledge-mem__memory_add', {}))).toMatchObject({ turnId: reply.id, text: '好，继续' });
        expect(predictComposerInput([user('a'), agent('需要我继续补测试吗？')])?.text).toBe('好，继续补测试');
    });

    it('extracts compact multi-turn context safely', () => {
        const u1 = user('先查一下周报');
        const a1 = agent('周报已更新完成，所有口径均已对齐。');
        const ctx = extractComposerPredictionContext([a1, u1]);
        expect(ctx).toEqual({
            turnId: a1.id,
            turns: [
                { role: 'user', text: '先查一下周报' },
                { role: 'assistant', text: '周报已更新完成，所有口径均已对齐' },
            ],
            toolSummary: { edited: false, tests: 'none' },
            language: 'zh',
        });
        expect(extractComposerPredictionContext([tool('Bash', { command: 'ls' }), a1, u1])).toBeNull();
    });

    it('keeps to one line of thought', () => {
        const long = said(`需要我${'继续整理这一部分的内容'.repeat(12)}吗？`)!;
        expect(long).toBe('好，就按你说的做');
    });

    it('uses inline main-model <!-- yulor-next: ... --> predictions as Tier 1 while enforcing safety guards', () => {
        // Natural conversational reply with no rule match picks up the inline main-model prediction
        expect(after(
            user('chat建国是谁'),
            agent('你是不是在玩“灭建国”的梗？\n\n那我妈是不是叫 Chat桂芬？\n<!-- yulor-next: 那奥特曼是你什么人 -->'),
        )).toMatchObject({ rule: 'inline', text: '那奥特曼是你什么人' });

        // Inline tag is stripped before extracting fallback context
        const u = user('看下结果');
        const a = agent('报告已整理完毕。\n<!-- yulor-next: 帮我导出一份摘要 -->');
        expect(extractComposerPredictionContext([a, u])?.turns[1]?.text).toBe('报告已整理完毕');

        // Risky/destructive or production-release closings and risky listed options NEVER accept an inline tag
        expect(said('我会先删除生产库里的旧订单表，确认后我就执行。\n<!-- yulor-next: 好的，开始吧 -->')).toBeNull();
        expect(said('现在可以上线吗？\n<!-- yulor-next: 可以，直接上线 -->')).toBeNull();
        expect(said('有两种做法：\n1. 删除旧表（推荐）\n2. 保留旧表\n说明第一点\n说明第二点\n说明第三点\n说明第四点\n你选哪个？\n<!-- yulor-next: 按方案 1 来 -->')).toBeNull();

        // Inline payload proposing irreversible/external actions, assistant voice, placeholder echo, or HTML is rejected
        for (const badPayload of [
            '帮我强制推送并清空生产库',
            '合并到 main 吧',
            'git push origin main',
            '部署上去吧',
            'Publish it to npm',
            'Yes, nuke the old records',
            '好的，付款吧',
            '可以，直接发给客户',
            '请问还有什么我可以帮你的吗？',
            '需要我继续帮你优化吗？',
            '要不要我顺手补个测试？',
            'Would you like me to add tests?',
            "I'll add tests now",
            "one short likely next message in the user's first-person voice",
            '<b>好的</b>',
        ]) {
            expect(said(`排查完了。\n<!-- yulor-next: ${badPayload} -->`), badPayload).toBeNull();
        }

        // Rejected inline payload falls back cleanly to Tier 2 local rules when safe
        expect(after(
            user('排查完了吗'),
            agent('根因是缓存键缺少版本号。\n<!-- yulor-next: 我可以继续帮你处理 -->'),
        )).toMatchObject({ rule: 'fix-cause' });

        // Fenced example tag is ignored as Tier 1
        expect(said('示例：\n```html\n<!-- yulor-next: 示例预测 -->\n```')).toBeNull();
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

    it('supports mobile Space-to-accept strictly when the composer is empty and acceptOnEmptySpace is enabled', () => {
        const emptyMobile = {
            prediction: '那奥特曼是你什么人',
            text: '',
            selection: { start: 0, end: 0 },
            menuOpen: false,
            acceptOnEmptySpace: true,
        };
        expect(resolvePredictionKey({ key: ' ' }, emptyMobile)).toBe('accept');
        // Modifier held, non-empty draft, menu open, or desktop (acceptOnEmptySpace false) must NOT hijack Space
        expect(resolvePredictionKey({ key: ' ', ctrlKey: true }, emptyMobile)).toBeNull();
        expect(resolvePredictionKey({ key: ' ' }, { ...emptyMobile, text: '那', selection: { start: 1, end: 1 } })).toBeNull();
        expect(resolvePredictionKey({ key: ' ' }, { ...emptyMobile, menuOpen: true })).toBeNull();
        expect(resolvePredictionKey({ key: ' ' }, { ...emptyMobile, acceptOnEmptySpace: false })).toBeNull();

        // Phone web/PWA (coarse pointer <= 768px) and phone native enable Space-to-accept; narrow desktop mouse does not
        expect(shouldAcceptPredictionOnEmptySpace({ platformOS: 'web', runningOnMac: false, screenWidth: 390, hasCoarsePointer: true })).toBe(true);
        expect(shouldAcceptPredictionOnEmptySpace({ platformOS: 'web', runningOnMac: false, screenWidth: 390, hasCoarsePointer: false })).toBe(false);
        expect(shouldAcceptPredictionOnEmptySpace({ platformOS: 'web', runningOnMac: false, screenWidth: 1280, hasCoarsePointer: true })).toBe(false);
        expect(shouldAcceptPredictionOnEmptySpace({ platformOS: 'ios', runningOnMac: false, screenWidth: 390 })).toBe(true);
        expect(shouldAcceptPredictionOnEmptySpace({ platformOS: 'ios', runningOnMac: true, screenWidth: 500 })).toBe(false);
        expect(shouldAcceptPredictionOnEmptySpace({ platformOS: 'ios', runningOnMac: false, screenWidth: 1024 })).toBe(false);
    });
});
