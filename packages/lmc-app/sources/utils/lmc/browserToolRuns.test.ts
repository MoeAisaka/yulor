import { describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '@/sync/typesMessage';
import { groupMessagesForDisplay } from '@/hooks/useGroupedMessages';
import { buildTurnTimeline } from '@/utils/turnTimeline';
vi.mock('@/components/tools/knownTools', () => ({ knownTools: { ToolSearch: { hidden: true } } }));
vi.mock('@/utils/toolDisplay', () => ({ getToolSummaryCategory: () => 'other', isInteractiveQuestionToolName: () => false }));
vi.mock('@/text', () => ({ t: (key: string) => key }));

import {
    buildBrowserRunIndex,
    cleanBrowserHost,
    describeBrowserStep,
    extractBrowserScreenshot,
    isBrowserRunMessage,
    resolveBrowserToolCall,
    safeRasterDataUri,
} from './browserToolRuns';

const PNG = `iVBORw0KGgo${'A'.repeat(20)}`;
const JPEG = `/9j/${'B'.repeat(20)}`;
let clock = 0;
const call = (id: string, name: string, input: unknown = {}, tool: Partial<ToolCall> = {}): Message => ({
    kind: 'tool-call', id, localId: null, createdAt: ++clock, children: [],
    tool: { name, input, state: 'completed', createdAt: clock, startedAt: clock, completedAt: clock, description: null, ...tool },
});
const page = (id: string, tool: string, input: unknown = {}, over: Partial<ToolCall> = {}) => call(id, `mcp__yulor-browser__${tool}`, input, over);
const user = (id: string): Message => ({ kind: 'user-text', id, localId: null, createdAt: ++clock, text: 'hi' });
const says = (id: string, text = 'ok', isThinking = false): Message => ({ kind: 'agent-text', id, localId: null, createdAt: ++clock, text, isThinking });
/** Written in reading order; the transcript is kept newest first. */
const index = (messages: Message[], options?: Parameters<typeof buildBrowserRunIndex>[1]) => buildBrowserRunIndex([...messages].reverse(), options);
const runs = (messages: Message[], options?: Parameters<typeof buildBrowserRunIndex>[1]) =>
    [...index(messages, options).byAnchorId.values()].map((run) => run.steps.map((step) => step.messageId).join('')).reverse();

describe('which calls are browser work', () => {
    it('sees through how each CLI names them', () => {
        const input = { url: 'https://example.com' };
        const expected = { browser: 'yulor', tool: 'navigate_page', input };
        expect(resolveBrowserToolCall('mcp__yulor-browser__navigate_page', input)).toEqual(expected);
        expect(resolveBrowserToolCall('mcp__yulor_browser__navigate_page', input)).toEqual(expected);
        expect(resolveBrowserToolCall('McpTool', { server: 'yulor-browser', tool: 'navigate_page', arguments: input })).toEqual(expected);
        expect(resolveBrowserToolCall('call_mcp_tool', { ServerName: '"yulor-browser"', ToolName: 'navigate_page', Arguments: JSON.stringify(input) })).toEqual(expected);
        expect(resolveBrowserToolCall('call_mcp_tool', { ServerName: 'chrome-bridge', ToolName: 'browser_open', Arguments: input })).toMatchObject({ browser: 'chrome' });
        for (const server of ['lmc', 'happy', 'yulor']) expect(resolveBrowserToolCall(`mcp__${server}__request_browser_handoff`, {})).toMatchObject({ browser: 'yulor', tool: 'request_browser_handoff' });
        expect(resolveBrowserToolCall('call_mcp_tool', { ServerName: 'lmc', ToolName: 'browser_inspect_diagnostics' })).toMatchObject({ browser: 'yulor' });
    });

    it('knows every listed tool', () => {
        for (const tool of ['new_page', 'navigate_page', 'click', 'fill', 'fill_form', 'hover', 'drag', 'press_key', 'wait_for', 'take_screenshot', 'take_snapshot', 'evaluate_script', 'handle_dialog', 'select_page', 'list_pages', 'resize_page', 'close_page']) {
            expect(resolveBrowserToolCall(`mcp__yulor-browser__${tool}`, {}), tool).not.toBeNull();
        }
        for (const tool of ['browser_open', 'browser_eval', 'browser_cdp', 'browser_tabs', 'browser_cookies', 'browser_status', 'browser_close', 'browser_pin', 'browser_unpin']) {
            expect(resolveBrowserToolCall(`mcp__chrome-bridge__${tool}`, {})?.browser, tool).toBe('chrome');
        }
    });

    it('leaves everything else alone', () => {
        for (const name of ['Bash', 'click', 'mcp__other__click', 'mcp__playwright__browser_click', 'mcp__lmc__spawn_worker', 'mcp__other__request_browser_handoff', 'McpTool', 'call_mcp_tool', '']) {
            expect(resolveBrowserToolCall(name, {}), name).toBeNull();
        }
        expect(resolveBrowserToolCall(undefined as any, null)).toBeNull();
    });

    it('keeps a call that waits for permission out, so its buttons stay visible', () => {
        const permission = (status: string) => page('a', 'click', {}, { state: 'running', permission: { id: 'p', status } as any });
        expect(isBrowserRunMessage(permission('pending'))).toBe(false);
        expect(isBrowserRunMessage(permission('approved'))).toBe(true);
        expect(runs([page('a', 'new_page'), permission('pending'), page('c', 'click')])).toEqual(['ac']);
        expect([...index([page('a', 'new_page'), permission('pending')]).absorbedMessageIds]).toEqual([]);
    });
});

describe('runs', () => {
    it('join neighbouring calls onto the oldest one', () => {
        const result = index([user('u'), page('a', 'new_page', { url: 'https://www.example.com/x?token=1' }), page('b', 'click'), page('c', 'take_snapshot')]);
        expect([...result.absorbedMessageIds].sort()).toEqual(['b', 'c']);
        expect(result.byAnchorId.get('a')).toMatchObject({ anchorId: 'a', browser: 'yulor', host: 'example.com', isLatest: true, inCurrentTurn: true });
    });

    it('are one card per turn, across other tools and progress notes', () => {
        const messages = [user('u1'), page('a', 'new_page'), call('x', 'Read'), says('t', 'looking'), call('y', 'mcp__yulor-desktop__screenshot'), page('b', 'click'), call('z', 'Bash'), page('c', 'take_snapshot'), user('u2'), page('d', 'click'), call('w', 'Bash'), page('e', 'click')];
        expect(runs(messages)).toEqual(['abc', 'de']);
        const result = index(messages);
        expect([...result.byAnchorId.keys()].sort()).toEqual(['a', 'd']);
        expect([...result.absorbedMessageIds].sort()).toEqual(['b', 'c', 'e']);
    });

    it('do not end at messages nobody sees', () => {
        const hidden = call('h', 'ToolSearch');
        const mail = user('m');
        expect(runs([page('a', 'click'), says('t', 'hm', true), says('e', '  '), hidden, mail, page('b', 'click')], { isInvisible: (message) => message.id === 'h', ignoredIds: new Set(['m']) })).toEqual(['ab']);
    });

    it('are latest only while nothing followed the newest browser call', () => {
        const run = (messages: Message[]) => [...index(messages).byAnchorId.values()][0];
        expect([run([page('a', 'click'), call('x', 'Bash'), page('b', 'click')]).isLatest, run([page('a', 'click'), page('b', 'click'), call('x', 'Bash')]).isLatest]).toEqual([true, false]);
    });

    it('know whether the agent is still there', () => {
        const flags = (messages: Message[]) => [...index(messages).byAnchorId.values()].map((run) => [run.isLatest, run.inCurrentTurn])[0];
        expect(flags([user('u'), page('a', 'click')])).toEqual([true, true]);
        expect(flags([user('u'), page('a', 'click'), call('x', 'Bash')])).toEqual([false, true]);
        expect(flags([page('a', 'click'), user('u')])).toEqual([false, false]);
    });

    it('cost nothing without browser work', () => {
        expect(index([user('u'), call('x', 'Bash')])).toBe(index([]));
    });

    it('keep the last picture and the last address', () => {
        const picture = (data: string, mimeType: string) => ({ content: [{ type: 'text', text: 'done' }, { type: 'image', data, mimeType }] });
        const run = index([
            page('a', 'new_page', { url: 'https://one.example' }), page('b', 'take_screenshot', {}, { result: picture(PNG, 'image/png') }),
            page('c', 'navigate_page', { url: 'https://two.example:8443/p' }), page('d', 'take_screenshot', {}, { result: picture(JPEG, 'image/jpeg'), completedAt: 99 }),
            page('e', 'navigate_page', { type: 'reload' }),
        ]).byAnchorId.get('a')!;
        expect([run.host, run.screenshot]).toEqual(['two.example:8443', { uri: `data:image/jpeg;base64,${JPEG}`, at: 99 }]);
    });
});

describe('words', () => {
    const say = (tool: string, input: object, status: any, zh = true) => describeBrowserStep(resolveBrowserToolCall(`mcp__${tool.startsWith('browser_') && tool !== 'browser_inspect_diagnostics' ? 'chrome-bridge' : /handoff|diagnostics/.test(tool) ? 'lmc' : 'yulor-browser'}__${tool}`, input)!, status, zh);

    it('say what happens, in both languages', () => {
        const input = { url: 'https://example.com/a' };
        expect([say('new_page', input, 'running'), say('navigate_page', input, 'completed'), say('browser_open', input, 'error')]).toEqual(['正在打开 example.com', '已打开 example.com', '打开 example.com 失败']);
        expect([say('new_page', input, 'running', false), say('new_page', input, 'completed', false), say('new_page', {}, 'completed', false)]).toEqual(['Opening example.com', 'Opened example.com', 'Opened a page']);
        expect([say('click', {}, 'completed'), say('fill', {}, 'running'), say('take_screenshot', {}, 'completed'), say('browser_inspect_diagnostics', {}, 'completed')]).toEqual(['点击页面元素', '输入内容', '截取页面预览', '检查页面诊断']);
        expect(say('navigate_page', { type: 'reload' }, 'completed')).toBe('刷新页面');
        expect(say('request_browser_handoff', {}, 'running')).toBe('等待你接管浏览器');
        expect([say('click', {}, 'stopped', false), say('click', {}, 'unknown'), say('click', {}, 'error')]).toEqual(['Clicking on the page (stopped)', '点击页面元素（未返回结果）', '点击页面元素失败']);
        expect(say('browser_cdp', { method: 'Page.captureScreenshot' }, 'completed')).toBe('截取页面预览');
    });

    it('never repeat what was typed or run, nor the rest of an address', () => {
        for (const zh of [true, false]) for (const status of ['running', 'completed', 'error']) {
            const text = [say('fill', { value: 'hunter2' }, status, zh), say('evaluate_script', { function: 'hunter2' }, status, zh), say('new_page', { url: 'https://me:hunter2@example.com/hunter2?k=hunter2' }, status, zh)].join();
            expect(text).not.toContain('hunter2');
        }
        expect(cleanBrowserHost('https://me:pw@www.example.com:8080/p?q=1#h')).toBe('example.com:8080');
        for (const url of ['about:blank', 'javascript:alert(1)', 'file:///etc/hosts', 'nonsense', '', null, 5]) expect(cleanBrowserHost(url)).toBeNull();
    });
});

describe('pictures', () => {
    it('are found in the shapes the CLIs use', () => {
        const uri = `data:image/png;base64,${PNG}`;
        for (const result of [
            { content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] },
            [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }],
            { output: [{ type: 'input_image', image_url: uri }] },
            JSON.stringify({ content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] }),
            uri,
        ]) expect(extractBrowserScreenshot(result)).toBe(uri);
    });

    it('are only ever PNG, JPEG or WebP, by content as well as by name', () => {
        expect(safeRasterDataUri(`UklGR${'A'.repeat(8)}`, 'image/webp')).toContain('data:image/webp;base64,');
        expect(safeRasterDataUri(JPEG, 'image/jpg')).toContain('data:image/jpeg;');
        const svg = btoa('<svg onload="alert(1)"/>');
        for (const [data, mime] of [[svg, 'image/svg+xml'], [svg, 'image/png'], [PNG, 'text/html'], [`${PNG}" onerror="x`, 'image/png'], [`iVBORw0KGgo${'A'.repeat(8_000_001)}`, 'image/png'], [null, 'image/png'], [PNG, undefined]]) {
            expect(safeRasterDataUri(data, mime)).toBeNull();
        }
        for (const result of ['https://example.com/a.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png,raw', { image_url: 'https://example.com/a.png' }, 'plain image text', '{broken image', null, 7]) {
            expect(extractBrowserScreenshot(result)).toBeNull();
        }
    });
});

describe('in the transcript', () => {
    const display = (messages: Message[], collapseCurrentTurn = true) => groupMessagesForDisplay([...messages].reverse(), true, { collapseCurrentTurn, timelineCurrentTurn: true });

    it('stands directly in the stream when a turn has no other tools', () => {
        const items = display([user('u'), page('a', 'new_page'), page('b', 'click'), says('t')]);
        expect(items.map((item) => [item.type, item.id])).toEqual([['message', 't'], ['message', 'a'], ['message', 'u']]);
    });

    it('stays visible in a process group that folds itself away', () => {
        for (const finished of [true, false]) {
            const items = display([user('u'), call('x', 'Bash'), page('a', 'new_page'), page('b', 'click'), call('y', 'Bash'), ...(finished ? [says('t')] : [])], finished);
            const group = items.find((item) => item.type === 'agent-work-group') as any;
            expect(group.messages.map((message: Message) => message.id)).toEqual(['y', 'a', 'x']);
            const timeline = buildTurnTimeline(group.messages, 0, !finished, clock + 1);
            // Plain messages are the part of a timeline that never collapses.
            expect(timeline.map((item) => [item.type, item.id])).toEqual([['step', 'x'], ['message', 'a'], ['step', 'y']]);
        }
    });

    it('hides the absorbed calls without grouping too', () => {
        expect(groupMessagesForDisplay([page('b', 'click'), page('a', 'click')], false).map((item) => item.id)).toEqual(['a']);
    });
});
