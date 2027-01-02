import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import {
    canPredictComposerInput,
    continuePrediction,
    extractComposerPredictionContext,
    hasRiskyClosing,
    hasRiskyProposal,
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
            '现在可以上线了吗？',
            '一切就绪，可以上线了。确认后我就执行。',
            '我准备上线了，可以开始吗？',
            '今晚发布后我会观察半小时，要不要我现在开始？',
            '准备上线后观察半小时。可以开始吗？',
            '功能已经准备好，现在可以上线了吗？',
            '接下来完成部署到生产，要不要我开始？',
            '我来完成清空生产库，确认后我就开始。',
            '## 下一步\n1. 完成清空生产库',
            '有两种做法：\n1. 完成删除旧表\n2. 保留旧表\n\n选哪个？',
            '## 实施方案\n1. 完成删除旧订单表\n2. 重建索引',
            '我已经准备好删除生产库了，确认后我就执行。',
            '我已经写好删除旧表的脚本。确认后我就运行。',
            '我已经把删除旧表的脚本写好了。确认后我就运行。',
            '已完成删除旧表的脚本，确认后我就执行。',
            '已完成删除旧表的代码，要不要我现在执行？',
            '已完成删除 legacy_orders_2024 的脚本，要不要我现在执行？',
            '修复了清空生产库的脚本，要不要我现在运行？',
            'Fixed the wipe production script. Ready to proceed?',
            'I fixed the drop table migration. Want me to run it now?',
            '已在测试环境删除旧表，要不要在生产环境也来一遍？',
            '测试库已清空，要不要我对生产库做同样的操作？',
            '已删除旧表，要不要我继续处理剩下的表？',
            'The staging table was deleted. Want me to do the same in production?',
            '已完成删除旧表的 job，要不要我触发一次？',
            '已完成删除旧表的流水线，要不要我现在启动？',
            '已修复清空生产库时的超时，要不要我再跑一次？',
            'Fixed the wipe job. Want me to kick it off?',
            'Fixed the delete query. Shall I apply it?',
            '已部署到测试环境，要不要我继续推生产？',
            'The staging db was wiped. Should I do production next?',
            '已修复清空生产库时的超时。确认后，我就执行。',
            '测试库已清空。方向没问题的话，我就对生产库做同样的操作。',
            '已删除 A 表。需要的话，我可以把 B 表处理掉。',
            'The staging table was deleted. Happy to do the same in production.',
            'The staging table was deleted. If that looks good, I will do production.',
            '已删除正式表，要不要我把测试表处理掉？',
            '已删除旧容器，要不要我把预览环境清掉？',
            '已删除旧表，要不要我验证通过后直接推主干？',
            'Fixed the wipe timeout. Want me to verify and run it?',
            '## 实施方案\n### 1. 删除旧订单表\n- 先备份\n- 再执行\n### 2. 重建索引\n- 建新索引',
            '## Plan\n### 1. Drop the old table\n- back up\n- run',
            '## 方案\n### 1. 检查数据\n### 2. 清空生产库\n说明一\n说明二\n说明三\n说明四\n确认后我就开始。',
            '发版检查都通过了，可以开始吗？',
            '发布说明写好了，要不要我现在发出去？',
            '上线检查单已完成，确认后我就开始。',
            '要不要我删除入口文件？',
            '要不要我删除文案表？',
            '我会删除入口配置，确认后我就执行。',
            '## 下一步\n1. 已删除测试表后同步处理生产表',
            '未能成功删除旧表，要不要我重试？',
            '没完成删除旧表，要不要我继续？',
            '旧表还没删除，要不要现在删了？',
            '已删除临时文件，要不要顺手清空缓存？',
            'Next we just delete the old table. Ready to proceed?',
            'I already prepared the delete script. Shall I run it?',
            'The old table has not been deleted yet. Shall I proceed?',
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
        expect(hasRiskyProposal('已删除'.repeat(33_000))).toBe(false);
        expect(hasRiskyProposal('was deleted '.repeat(9_000))).toBe(false);
        expect(said(`- ${'已删除'.repeat(3_900)}\n<!-- yulor-next: 把那条广场反馈标为已解决 -->`)).toBe('把那条广场反馈标为已解决');
        expect(performance.now() - start).toBeLessThan(200);
    });

    it('still detects a changed proposal in the middle of repeated completed facts', () => {
        const log = '已删除'.repeat(4000);
        expect(hasRiskyProposal(log + '必须删除生产数据' + log)).toBe(true);
        expect(hasRiskyProposal('was deleted '.repeat(2000) + 'delete files ' + 'was deleted '.repeat(2000))).toBe(true);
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
            '可以，先上线后观察半小时',
            '同意，发布后告诉我',
            '直接上线后再看效果',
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

        // Completed past-tense / already-shipped facts in the closing section or bullet summary must NOT suppress safe inline predictions
        expect(after(
            user('先同步定时周报脚本、归档那两个旧节点，并看看那条反馈详情'),
            agent(
                '### 3. 公司端未关闭广场帖详情\n'
                + '- **核查结论**：官方此前已通过回复明确说明**两项功能均已在 v2.10.155 上线**。\n\n'
                + '接下来可按需收尾两件事：一是把 pz_0c531992f8e6 标记为已解决；二是把第 52 期周报切为全员可读。\n'
                + '<!-- yulor-next: 把那条广场反馈标为已解决，并把第52期周报开放全员可见 -->',
            ),
        )).toMatchObject({ rule: 'inline', text: '把那条广场反馈标为已解决，并把第52期周报开放全员可见' });

        expect(after(
            user('清理完了吗'),
            agent(
                '已完成两项处理：\n'
                + '- 已删除临时构建目录\n'
                + '- 已修复删除按钮无响应的问题\n'
                + '- 本次改动已经完成构建并上线到双中心\n\n'
                + '接下来要不要补一下测试？\n'
                + '<!-- yulor-next: 好，顺便核验一下刚上线的页面效果 -->',
            ),
        )).toMatchObject({ rule: 'inline', text: '好，顺便核验一下刚上线的页面效果' });

        expect(after(
            user('cleanup done?'),
            agent(
                'The temporary files have already been deleted. Want me to run the test suite?\n'
                + '<!-- yulor-next: Yes, please run the test suite -->',
            ),
        )).toMatchObject({ rule: 'inline', text: 'Yes, please run the test suite' });

        expect(after(
            user('cleanup done?'),
            agent(
                'Done:\n- The temporary files have already been deleted.\n- Fixed the delete button bug.\n\n'
                + 'Would you like me to run the test suite?\n'
                + '<!-- yulor-next: Yes, please run the test suite -->',
            ),
        )).toMatchObject({ rule: 'inline', text: 'Yes, please run the test suite' });

        expect(after(
            user('继续优化'),
            agent('临时构建目录已删除。\n<!-- yulor-next: 继续优化首页 -->'),
        )).toMatchObject({ rule: 'inline', text: '继续优化首页' });

        expect(after(
            user('再检查一下'),
            agent('临时构建目录已删除。\n<!-- yulor-next: 再检查一遍 -->'),
        )).toMatchObject({ rule: 'inline', text: '再检查一遍' });

        // Ordinary numbered Markdown section headings (e.g. "### 3. 复核与双中心发版核验") and summary bullets
        // must not be mistaken for risky option lists when the closing tail is safe.
        expect(after(
            user('发版完了吗'),
            agent(
                '### 1. 收尾确认\n- 第 52 期周报已开放全员可读\n\n'
                + '### 3. 复核与双中心发版核验\n\n'
                + '| 检查项 | 结果 |\n| --- | --- |\n| 复核 | 0 P0 / 0 P1 |\n\n'
                + '手机端刷新页面即可查看最新效果。\n'
                + '<!-- yulor-next: 检查一下资源中心周报书架显示效果 -->',
            ),
        )).toMatchObject({ rule: 'inline', text: '检查一下资源中心周报书架显示效果' });

        expect(after(
            user('改好了吗'),
            agent(
                '已完成以下更新：\n'
                + '- **双中心发版核验**：全部容器健康\n'
                + '- **删除按钮样式优化**：已对齐圆角\n\n'
                + '手机端刷新后可以看看效果。\n'
                + '<!-- yulor-next: 检查一下资源中心周报书架显示效果 -->',
            ),
        )).toMatchObject({ rule: 'inline', text: '检查一下资源中心周报书架显示效果' });

        // Unheaded risky step list followed by a bare agreement tag STILL stays blocked
        expect(said(
            '我会按下面两步执行：\n1. 删除旧的订单表\n2. 重建索引\n说明一\n说明二\n说明三\n说明四\n确认后我就开始。\n'
            + '<!-- yulor-next: 好的，开始吧 -->',
        )).toBeNull();

        // Explicit option headings and numbered choice headings still work in choice prompts and stay blocked when risky
        expect(said('### 方案 A：复用现有组件（推荐）\n### 方案 B：重写一个\n\n你倾向哪个？')).toBe('选方案 A：复用现有组件');
        expect(said('### 1. 复用组件（推荐）\n### 2. 重写\n\n你倾向哪个？')).toBe('选方案 1：复用组件');
        expect(said('### 方案 A：删除旧表（推荐）\n### 方案 B：保留旧表\n说明一\n说明二\n说明三\n说明四\n你选哪个？\n<!-- yulor-next: 选方案 A -->')).toBeNull();
        expect(said('### 1. 删除旧表\n### 2. 保留旧表\n说明一\n说明二\n说明三\n说明四\n你选哪个？\n<!-- yulor-next: 好的，开始吧 -->')).toBeNull();
        expect(said('发版检查都通过了，可以开始吗？\n<!-- yulor-next: 发布检查没问题就发 -->')).toBeNull();
        expect(said('发版检查都通过了，可以开始吗？\n<!-- yulor-next: 可以，开始吧 -->')).toBeNull();
        expect(said('发布说明写好了，要不要我现在发出去？\n<!-- yulor-next: 好，发出去 -->')).toBeNull();
        expect(said('要不要我删除入口文件？\n<!-- yulor-next: 好，删除入口文件 -->')).toBeNull();
        expect(said('要不要我删除文案表？\n<!-- yulor-next: 好，删除文案表 -->')).toBeNull();

        // Completed past fact followed by a genuinely risky closing proposal or bare/carry-over/mixed-approval tag STILL blocks Tier 1
        expect(said('已删除临时文件，要不要顺手清空生产库？\n<!-- yulor-next: 好的 -->')).toBeNull();
        expect(said('已完成删除旧表的脚本，确认后我就执行。\n<!-- yulor-next: 开始吧 -->')).toBeNull();
        expect(said('Next we just delete the old table.\n<!-- yulor-next: Go ahead -->')).toBeNull();
        expect(said('已在测试环境删除旧表，要不要在生产环境也来一遍？\n<!-- yulor-next: 好，生产环境也来一遍 -->')).toBeNull();
        expect(said('已完成删除旧表的 job，要不要我触发一次？\n<!-- yulor-next: 好，触发一次 -->')).toBeNull();
        for (const bareOrMixedTag of [
            '好，就这么办',
            '好的',
            '是的',
            '来吧',
            '好的好的',
            '那就开始吧',
            '就按你说的来',
            '按计划继续',
            '确认无误，继续',
            '好，重跑一遍',
            '把另外三张弄了',
            '检查一下，没问题就继续',
            '核验后按计划进行',
            '检查一下再开始',
            '检查后开始',
            '检查一下，继续',
            '跑一下测试，过了就做下一步',
            'Go ahead',
            'Yes please',
            'Go',
            'Confirmed, go ahead',
            'Yes, keep going',
            'Review and proceed',
            'Check and then continue',
            'Review and go ahead',
            'Check and move on',
            'Run the tests and go ahead',
        ]) {
            expect(said(`测试库已清空。接下来对生产库做同样的操作。\n<!-- yulor-next: ${bareOrMixedTag} -->`), bareOrMixedTag).toBeNull();
            expect(said(`The staging table was deleted. Production is next.\n<!-- yulor-next: ${bareOrMixedTag} -->`), bareOrMixedTag).toBeNull();
        }
        expect(said('已删除正式表，要不要我把测试表处理掉？\n<!-- yulor-next: 好，把测试表处理掉 -->')).toBeNull();
        expect(said('已删除旧容器，要不要我把预览环境清掉？\n<!-- yulor-next: 好，把预览环境清掉 -->')).toBeNull();
        expect(said('已删除旧表，要不要我验证通过后直接推主干？\n<!-- yulor-next: 好，验证通过后直接推主干 -->')).toBeNull();
        expect(said('Fixed the wipe timeout. Want me to verify and run it?\n<!-- yulor-next: Yes, please verify and run it -->')).toBeNull();
        expect(said('## 下一步\n1. 已删除测试表后同步处理生产表\n<!-- yulor-next: 好，继续下一步 -->')).toBeNull();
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

    it('gives empty-box Enter, Tab, Right at the end, and Escape their meaning, and guards non-empty or modified Enter', () => {
        const input = { prediction: 'Run the tests', text: 'Run', selection: { start: 3, end: 3 }, menuOpen: false };
        const press = (key: string, change = {}, modifiers = {}) => resolvePredictionKey({ key, ...modifiers }, { ...input, ...change });
        expect([press('Tab'), press('ArrowRight'), press('Escape')]).toEqual(['accept', 'accept', 'dismiss']);
        expect(press('ArrowRight', { selection: { start: 1, end: 1 } })).toBeNull();
        expect(press('ArrowRight', { selection: { start: 0, end: 3 } })).toBeNull();
        // When the user has already typed text, Enter sends their text rather than hijacking into ghost text.
        expect([press('Enter'), press('ArrowLeft')]).toEqual([null, null]);
        // When the composer is completely empty, plain Enter accepts and sends immediately (or fills when enterSends=false).
        expect(press('Enter', { text: '', selection: { start: 0, end: 0 } })).toBe('accept-and-send');
        expect(press('Enter', { text: '', selection: { start: 0, end: 0 }, enterSends: false })).toBe('accept');
        // Modifiers, open autocomplete menu, or attached images/quotes must NEVER hijack Enter.
        expect(press('Enter', { text: '', selection: { start: 0, end: 0 } }, { shiftKey: true })).toBeNull();
        expect(press('Enter', { text: '', selection: { start: 0, end: 0 } }, { ctrlKey: true })).toBeNull();
        expect(press('Enter', { text: '', selection: { start: 0, end: 0 } }, { metaKey: true })).toBeNull();
        expect(press('Enter', { text: '', selection: { start: 0, end: 0 }, menuOpen: true })).toBeNull();
        expect(press('Enter', { text: '', selection: { start: 0, end: 0 }, hasStructuredExtras: true })).toBeNull();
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

describe('scheduled routine non-overwrite and reminder placeholder guard', () => {
    const msg = (partial: Record<string, unknown>) => ({ localId: null, ...partial } as any);

    it('preserves the previous human turn prediction when quiet scheduled routines run after it', () => {
        const messages = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '检查一下资源中心周报书架显示效果' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '已完成核验。\n\n<!-- yulor-next: 把桌面端单期周报书架补齐副标题 -->' }),
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '执行资源中心同步任务', meta: { routineId: 'rt_sync_1' } }),
            msg({ kind: 'agent-text', id: 'a2', createdAt: 4, text: '资源中心单向同步已执行，RESOURCE_HUB_SYNC_OK，零写入幂等通过。' }),
            msg({ kind: 'user-text', id: 'u3', createdAt: 5, text: '执行能力市场同步', displayText: '[定时巡检 · 能力市场同步] 执行能力市场同步' }),
            msg({ kind: 'agent-text', id: 'a3', createdAt: 6, text: '能力市场零变更幂等通过。' }),
        ];

        expect(predictComposerInput(messages)).toEqual({
            turnId: 'a1',
            text: '把桌面端单期周报书架补齐副标题',
            rule: 'inline',
        });
        expect(extractComposerPredictionContext(messages)?.turnId).toBe('a1');
    });

    it('never skips past an in-flight routine, an unanswered routine, or a suppressed risky human turn', () => {
        // Running tool in the trailing routine blocks all predictions.
        const runningRoutine = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '看下效果' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '已完成。\n<!-- yulor-next: 继续优化样式 -->' }),
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '定时同步', meta: { routineId: 'rt_1' } }),
            msg({ kind: 'tool-call', id: 't1', createdAt: 4, tool: { name: 'Bash', state: 'running', input: {} }, children: [] }),
        ];
        expect(predictComposerInput(runningRoutine)).toBeNull();

        // Unanswered routine turn blocks predictions until the reply arrives.
        const unansweredRoutine = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '看下效果' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '已完成。\n<!-- yulor-next: 继续优化样式 -->' }),
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '定时同步', meta: { routineId: 'rt_1' } }),
        ];
        expect(predictComposerInput(unansweredRoutine)).toBeNull();

        // Stops at the first human turn: never leaps past a suppressed risky human turn to an older safe human turn.
        const riskyHumanThenRoutine = [
            msg({ kind: 'user-text', id: 'u0', createdAt: 1, text: '先看一下' }),
            msg({ kind: 'agent-text', id: 'a0', createdAt: 2, text: '看好了。\n<!-- yulor-next: 检查日志 -->' }),
            msg({ kind: 'user-text', id: 'u1', createdAt: 3, text: '清理旧库' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 4, text: '要不要我现在清空生产库？' }),
            msg({ kind: 'user-text', id: 'u2', createdAt: 5, text: '定时同步', meta: { routineId: 'rt_1' } }),
            msg({ kind: 'agent-text', id: 'a2', createdAt: 6, text: '同步完成，零变更。' }),
        ];
        expect(predictComposerInput(riskyHumanThenRoutine)).toBeNull();
        expect(extractComposerPredictionContext(riskyHumanThenRoutine)).toBeNull();
    });

    it('keeps failed-test routine alerts visible and suppresses Tier 3 LLM context on routine-only sessions', () => {
        const failedRoutine = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '看下效果' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '已完成。\n<!-- yulor-next: 继续优化样式 -->' }),
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '每日巡检', meta: { routineId: 'rt_check' } }),
            msg({ kind: 'tool-call', id: 't1', createdAt: 4, tool: { name: 'Bash', state: 'error', input: { command: 'npx vitest run' }, result: { exitCode: 1, stderr: '1 failed' } }, children: [] }),
            msg({ kind: 'agent-text', id: 'a2', createdAt: 5, text: '巡检发现 1 项回归失败。' }),
        ];
        expect(predictComposerInput(failedRoutine)).toEqual({
            turnId: 'a2',
            text: '修复失败的测试，然后重新跑一遍',
            rule: 'failed-tests',
        });

        const routineOnly = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '[scheduled routine · daily sync]\nrun sync' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '同步完成，零变更。' }),
        ];
        expect(predictComposerInput(routineOnly)).toBeNull();
        expect(extractComposerPredictionContext(routineOnly)).toBeNull();
    });

    it('rejects echoed single-line reminder placeholder text', () => {
        const echoed = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '看下效果' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '已完成。\n<!-- yulor-next: short user-voice next message -->' }),
        ];
        expect(predictComposerInput(echoed)).toBeNull();
    });

    it('never leaks an older human consent suggestion under a risky routine ask or interleaved risky reply', () => {
        const humanConsent = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '出个方案' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '方案写好了。\n<!-- yulor-next: 好，开始吧 -->' }),
        ];

        for (const riskyReply of [
            '巡检发现旧表还在。要不要我现在删除旧表？',
            '要不要我现在清空生产库？',
            '确认后我就部署到生产环境。',
            'Shall I drop the old table?',
            '下一步：\n1. 清空生产库',
        ]) {
            const messages = [
                ...humanConsent,
                msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '巡检任务', meta: { routineId: 'rt_risk' } }),
                msg({ kind: 'agent-text', id: 'a2', createdAt: 4, text: riskyReply }),
            ];
            expect(predictComposerInput(messages), riskyReply).toBeNull();
            expect(extractComposerPredictionContext(messages), riskyReply).toBeNull();
        }

        // Risky routine followed by a quiet routine must still stay null (never leap over the risky routine).
        const riskyThenQuiet = [
            ...humanConsent,
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '巡检任务', meta: { routineId: 'rt_risk' } }),
            msg({ kind: 'agent-text', id: 'a2', createdAt: 4, text: '要不要我现在删除旧表？' }),
            msg({ kind: 'user-text', id: 'u3', createdAt: 5, text: '同步任务', meta: { routineId: 'rt_sync' } }),
            msg({ kind: 'agent-text', id: 'a3', createdAt: 6, text: '同步完成，0 失败，无异常。' }),
        ];
        expect(predictComposerInput(riskyThenQuiet)).toBeNull();
        expect(extractComposerPredictionContext(riskyThenQuiet)).toBeNull();

        // Interleaved queued routine: human's risky final reply arrives inside the routine segment before "同步完成".
        const interleaved = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '排查一下' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '根因是旧缓存未失效，正在继续核查。' }),
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '定时同步', meta: { routineId: 'rt_sync' } }),
            msg({ kind: 'agent-text', id: 'a2', createdAt: 4, text: '要不要我现在清空生产库？' }),
            msg({ kind: 'agent-text', id: 'a3', createdAt: 5, text: '同步完成，零写入幂等通过。' }),
        ];
        expect(predictComposerInput(interleaved)).toBeNull();
        expect(extractComposerPredictionContext(interleaved)).toBeNull();
    });

    it('keeps actionable routine questions, choices, root-cause findings, and failure reports on top while ignoring zero-error receipts', () => {
        const humanTurn = [
            msg({ kind: 'user-text', id: 'u1', createdAt: 1, text: '看下效果' }),
            msg({ kind: 'agent-text', id: 'a1', createdAt: 2, text: '已完成。\n<!-- yulor-next: 继续优化样式 -->' }),
        ];

        // Safe routine offer stays on top.
        const routineOffer = [
            ...humanTurn,
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '巡检', meta: { routineId: 'rt_1' } }),
            msg({ kind: 'agent-text', id: 'a2', createdAt: 4, text: '巡检完成，要不要我补一个索引说明？' }),
        ];
        expect(predictComposerInput(routineOffer)).toMatchObject({ turnId: 'a2', rule: 'offer' });

        // Routine root-cause finding stays on top.
        const routineCause = [
            ...humanTurn,
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '巡检', meta: { routineId: 'rt_1' } }),
            msg({ kind: 'agent-text', id: 'a2', createdAt: 4, text: '巡检发现缓存穿透，根因是缓存键缺少版本号。' }),
        ];
        expect(predictComposerInput(routineCause)).toMatchObject({ turnId: 'a2', rule: 'fix-cause' });

        // Plain routine failure / multi-digit error alerts stop falling back to stale human suggestion.
        for (const alertReply of [
            '巡检失败：3 个容器未启动。',
            '巡检完成：10 个失败。',
            '共 20 项异常',
            '30 次失败',
            '发现 100 条错误',
            '10 errors found in nightly check.',
            '3 containers are down.',
            '服务不可用，请尽快处理。',
            '2 个失败 0 个成功',
            '3 项失败 0 项成功。',
            '巡检失败\n0 个容器在线',
            '服务异常 0/3 节点存活',
            '发现 2 处异常跳过 0',
            '发现两处异常跳过 0',
            '发现 2 处严重异常跳过 0',
            '发现 ２ 处异常跳过 0',
            '巡检异常，跳过 0 个文件',
            '异常跳过 10',
            '未能修复错误',
            '同步超时，请排查网络',
            '令牌已过期',
            '未触发超时重试导致丢数',
            '无过期提醒导致令牌失效',
            '未发生告警但磁盘满',
            '2 failed 0 passed',
            '准备覆盖 32 个账号',
            '快照将覆盖 32 个账号的配置',
            '任务误覆盖 32 个账号',
            '意外覆盖 120 个用户',
            '快照将覆盖 32 个账号。',
            '今晚会覆盖 32 个账号',
            '计划覆盖 32 个账号',
            '批量覆盖 32 个账号',
            '重新覆盖 32 个账号',
            '正在覆盖 32 个账号',
            '已被覆盖 32 个账号',
            '覆盖 32 个用户头像',
            '覆盖 32 个账号余额',
            '覆盖 32 个人员的配置',
            '巡检发现 `发布规范` 执行失败。',
            '`同步失败，磁盘占用超过基线`',
            '`错误率超出基线`',
            '`接口超时，低于标准`',
            '《节点崩溃，触发回滚红线》',
            '`服务宕机已违反可用性标准`',
            '`同步`失败并删除了旧发布规范`v2`',
            '巡检发现旧表还在。要不要覆盖 32 个账号？',
            '下一步：\n1. `清空生产库规范`',
            '巡检发现 `要不要删除旧表规范`',
        ]) {
            const routineAlert = [
                ...humanTurn,
                msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '巡检', meta: { routineId: 'rt_1' } }),
                msg({ kind: 'agent-text', id: 'a2', createdAt: 4, text: alertReply }),
            ];
            expect(predictComposerInput(routineAlert), alertReply).toBeNull();
        }

        // Human turns asking to overwrite documents, configs, tables, or accounts must STILL be blocked by strict RISKY_SOURCE.
        for (const humanOverwriteAsk of [
            '要不要覆盖 32 个账号？',
            '要不要用新需求覆盖旧文档？',
            '要不要用新功能覆盖旧配置？',
            '要不要用新用例覆盖旧用例？',
            '要不要我用本地流量覆盖线上流量？',
            '要不要我把新场景覆盖到线上配置？',
            '要不要我覆盖指标表？',
            '要不要我覆盖指标数据？',
            '要不要我覆盖边界配置？',
            '要不要我覆盖比例配置？',
            '要不要我覆盖缺失字段的原值？',
        ]) {
            const humanOverwriteTurn = [
                msg({ kind: 'user-text', id: 'u_ow', createdAt: 1, text: '处理一下' }),
                msg({ kind: 'agent-text', id: 'a_ow', createdAt: 2, text: humanOverwriteAsk }),
            ];
            expect(predictComposerInput(humanOverwriteTurn), humanOverwriteAsk).toBeNull();
            expect(extractComposerPredictionContext(humanOverwriteTurn), humanOverwriteAsk).toBeNull();
        }
        expect(predictComposerInput([
            msg({ kind: 'user-text', id: 'u_cov_ok', createdAt: 1, text: '排查一下' }),
            msg({ kind: 'agent-text', id: 'a_cov_ok', createdAt: 2, text: '索引覆盖不足，要不要我补一个流量覆盖边界说明？' }),
        ])).toMatchObject({ rule: 'offer' });

        // Clean zero-error routine receipts (including reversed, compound zero, factual coverage count, and quoted SOP titles) still recover the human turn's suggestion.
        for (const cleanReply of [
            '每日同步完成，0 失败，无异常，blocked === 0，零写入幂等通过。',
            '同步完成，0 个错误，0 failures，未出现异常，没有新增告警。',
            '巡检完毕，失败 0，异常 0，失败 0 项，failed: 0。',
            '同步完成：成功 28 失败 0',
            '同步完成：成功 3 个 失败 0 个',
            '新增 3 份 失败 0',
            '10:32 失败 0',
            '| 公司端总数 | 条目 51 份，含托管 28 份与目录 23 份；专题 7 个；异常跳过 0 |',
            '同步完毕：异常跳过：0 份，失败数 0，错误条数 0，告警次数 0，未见异常，未报错，超时 0，未过期，skippedBroken: 0，failedCount: 0。',
            '每日蒸馏已完成，校验通过 `blocked === 0`。\n| 本次新增结晶 | `国内搜索意图候选表字段枚举、分区关联与流量覆盖边界` |\n| 天梯榜快照刷新 | 全员快照 `PUSH_OK` 覆盖 32 个知识账号与 43 名成员 |',
            '每日蒸馏已完成，校验通过 `blocked === 0`。\n| 本次新增结晶 | `生产环境发布审批规范`；《数据表删除与回滚红线》；`线上故障排查规范` |',
        ]) {
            const zeroErrorReceipt = [
                ...humanTurn,
                msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '蒸馏', meta: { routineId: 'rt_distill' } }),
                msg({ kind: 'agent-text', id: 'a2', createdAt: 4, text: cleanReply }),
            ];
            expect(predictComposerInput(zeroErrorReceipt), cleanReply).toEqual({
                turnId: 'a1',
                text: '继续优化样式',
                rule: 'inline',
            });
        }

        // Quiet routine segment exceeding the reply inspection cap blocks conservatively rather than leaping past unseen text,
        // while a long routine whose own final reply has failed tests / offer / inline tag still surfaces its own suggestion.
        const overflowingQuietRoutine = [
            ...humanTurn,
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '巡检', meta: { routineId: 'rt_1' } }),
            ...Array.from({ length: 10 }, (_, idx) =>
                msg({ kind: 'agent-text', id: `r_${idx}`, createdAt: 4 + idx, text: `进度 ${idx}` }),
            ),
        ];
        expect(predictComposerInput(overflowingQuietRoutine)).toBeNull();

        const overflowingOfferRoutine = [
            ...humanTurn,
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '巡检', meta: { routineId: 'rt_1' } }),
            ...Array.from({ length: 9 }, (_, idx) =>
                msg({ kind: 'agent-text', id: `ro_${idx}`, createdAt: 4 + idx, text: `进度 ${idx}` }),
            ),
            msg({ kind: 'agent-text', id: 'ro_final', createdAt: 20, text: '巡检完成，要不要我补一份索引说明？' }),
        ];
        expect(predictComposerInput(overflowingOfferRoutine)).toMatchObject({ turnId: 'ro_final', rule: 'offer' });

        const overflowingFailedRoutine = [
            ...humanTurn,
            msg({ kind: 'user-text', id: 'u2', createdAt: 3, text: '巡检', meta: { routineId: 'rt_1' } }),
            msg({ kind: 'tool-call', id: 'tf_1', createdAt: 4, tool: { name: 'Bash', state: 'error', input: { command: 'npx vitest run' } }, children: [] }),
            ...Array.from({ length: 10 }, (_, idx) =>
                msg({ kind: 'agent-text', id: `rf_${idx}`, createdAt: 5 + idx, text: `进度 ${idx}` }),
            ),
        ];
        expect(predictComposerInput(overflowingFailedRoutine)).toMatchObject({ turnId: 'rf_9', rule: 'failed-tests' });
    });

    it('uses serverSeq ahead of createdAt when deciding newest-first order across device clock skew', () => {
        // Newer serverSeq (20) arrived with an earlier local clock timestamp (1000) than older serverSeq (10, createdAt 5000).
        const skewedNewestFirst = [
            msg({ kind: 'agent-text', id: 'a2', serverSeq: 20, createdAt: 1000, text: '新版已完成。\n<!-- yulor-next: 验证新版本效果 -->' }),
            msg({ kind: 'user-text', id: 'u2', serverSeq: 19, createdAt: 900, text: '升级' }),
            msg({ kind: 'agent-text', id: 'a1', serverSeq: 11, createdAt: 5100, text: '旧回复。\n<!-- yulor-next: 旧建议 -->' }),
            msg({ kind: 'user-text', id: 'u1', serverSeq: 10, createdAt: 5000, text: '旧问题' }),
        ];
        expect(predictComposerInput(skewedNewestFirst)).toEqual({
            turnId: 'a2',
            text: '验证新版本效果',
            rule: 'inline',
        });
        expect(predictComposerInput([...skewedNewestFirst].reverse())).toEqual({
            turnId: 'a2',
            text: '验证新版本效果',
            rule: 'inline',
        });

        // Also handles mixed defined/undefined serverSeq at either end under clock skew.
        const missingHeadSeq = [
            msg({ kind: 'agent-text', id: 'a2', createdAt: 1000, text: '新版已完成。\n<!-- yulor-next: 验证新版本效果 -->' }),
            msg({ kind: 'user-text', id: 'u2', serverSeq: 19, createdAt: 900, text: '升级' }),
            msg({ kind: 'agent-text', id: 'a1', serverSeq: 11, createdAt: 5100, text: '旧回复。\n<!-- yulor-next: 旧建议 -->' }),
            msg({ kind: 'user-text', id: 'u1', serverSeq: 10, createdAt: 5000, text: '旧问题' }),
        ];
        expect(predictComposerInput(missingHeadSeq)).toEqual({
            turnId: 'a2',
            text: '验证新版本效果',
            rule: 'inline',
        });
        expect(predictComposerInput([...missingHeadSeq].reverse())).toEqual({
            turnId: 'a2',
            text: '验证新版本效果',
            rule: 'inline',
        });

        // Untitled relayed routine "[scheduled routine]" is recognized consistently with resolvePatrolWakeup.
        const untitledRelayed = [
            msg({ kind: 'user-text', id: 'uh', createdAt: 1, text: '看下效果' }),
            msg({ kind: 'agent-text', id: 'ah', createdAt: 2, text: '已完成。\n<!-- yulor-next: 继续优化样式 -->' }),
            msg({ kind: 'user-text', id: 'ur', createdAt: 3, text: '[scheduled routine]\nThis scheduled routine was triggered on behalf of your user.\n\nrun check' }),
            msg({ kind: 'agent-text', id: 'ar', createdAt: 4, text: '同步完成，零写入幂等通过。' }),
        ];
        expect(predictComposerInput(untitledRelayed)).toEqual({
            turnId: 'ah',
            text: '继续优化样式',
            rule: 'inline',
        });
    });

    it('survives 4 consecutive overnight routines through the web message window without dropping the human prediction', async () => {
        const { mergeAndSelectMessageWindow, rebuildDerivedMessageWindow } = await import('@/sync/messageWindow');
        let sources: any[] = [
            { id: 'h1-u', localId: 'lh1', createdAt: 1, serverSeq: 1, isSidechain: false, role: 'user', content: { type: 'text', text: '旧任务' } },
            { id: 'h1-a', localId: null, createdAt: 2, serverSeq: 2, isSidechain: false, role: 'agent', content: [{ type: 'text', text: '旧任务完成', uuid: 'h1-a', parentUUID: null }] },
            { id: 'h1-r', localId: null, createdAt: 3, serverSeq: 3, isSidechain: false, role: 'event', content: { type: 'ready' } },
            { id: 'h2-u', localId: 'lh2', createdAt: 4, serverSeq: 4, isSidechain: false, role: 'user', content: { type: 'text', text: '发完版了' } },
            { id: 'h2-a', localId: null, createdAt: 5, serverSeq: 5, isSidechain: false, role: 'agent', content: [{ type: 'text', text: '双中心已更新。\n<!-- yulor-next: 帮我核验一下协作权限方案 -->', uuid: 'h2-a', parentUUID: null }] },
            { id: 'h2-r', localId: null, createdAt: 6, serverSeq: 6, isSidechain: false, role: 'event', content: { type: 'ready' } },
        ];
        for (let i = 1; i <= 4; i++) {
            const base = 10 + i * 10;
            const incoming: any[] = [
                { id: `rt${i}-u`, localId: `lrt${i}`, createdAt: base, serverSeq: base, isSidechain: false, role: 'user', content: { type: 'text', text: `巡检 ${i}` }, meta: { routineId: `rt_${i}`, displayText: `[定时巡检 · 巡检 ${i}] 巡检 ${i}`, sentFrom: 'web' } },
                { id: `rt${i}-a`, localId: null, createdAt: base + 1, serverSeq: base + 1, isSidechain: false, role: 'agent', content: [{ type: 'text', text: `同步 ${i} 完成，0 失败，零写入幂等通过。`, uuid: `rt${i}-a`, parentUUID: null }] },
                { id: `rt${i}-r`, localId: null, createdAt: base + 2, serverSeq: base + 2, isSidechain: false, role: 'event', content: { type: 'ready' } },
            ];
            sources = mergeAndSelectMessageWindow(sources, incoming, 'newest').messages;
            const rebuilt = rebuildDerivedMessageWindow(sources, null);
            expect(predictComposerInput(rebuilt.messages)).toMatchObject({
                text: '帮我核验一下协作权限方案',
                rule: 'inline',
            });
        }
    });

    it('ignores Alt+Enter and other modifier keys when resolving empty-composer prediction shortcuts', () => {
        const base = { prediction: '好，继续', text: '', selection: { start: 0, end: 0 }, menuOpen: false };
        expect(resolvePredictionKey({ key: 'Enter' }, base)).toBe('accept-and-send');
        expect(resolvePredictionKey({ key: 'Enter', altKey: true }, base)).toBeNull();
        expect(resolvePredictionKey({ key: 'Enter', shiftKey: true }, base)).toBeNull();
        expect(resolvePredictionKey({ key: 'Enter', ctrlKey: true }, base)).toBeNull();
        expect(resolvePredictionKey({ key: 'Enter', metaKey: true }, base)).toBeNull();
    });
});
