import { describe, expect, it } from 'vitest';
import type { FetchLike } from './client';
import {
    BOT_REPLY_MAX_CHARS,
    boundBotReplyText,
    createAndDeliverAiCard,
    createBotReplySession,
    DINGTALK_CARD_CREATE_URL,
    DINGTALK_CARD_STREAM_URL,
    replyViaSessionWebhook,
    streamAiCard,
    validateDingtalkWebhookUrl,
} from './botReply';

const WEBHOOK = 'https://oapi.dingtalk.com/robot/sendBySession?session=abc123';
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

type Call = { url: string; method?: string; headers?: Record<string, string>; redirect?: string; body: any };

function fakeDingtalk(opts: { createStatus?: number; streamStatus?: (call: number) => number; webhook?: { status: number; body: unknown } } = {}) {
    const calls: Call[] = [];
    let streamCalls = 0;
    const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, method: init?.method, headers: init?.headers, redirect: init?.redirect, body: init?.body ? JSON.parse(init.body) : null });
        const json = (status: number, body: unknown) => ({ status, ok: status === 200, json: async () => body });
        if (url === DINGTALK_CARD_CREATE_URL) return json(opts.createStatus ?? 200, { success: true });
        if (url === DINGTALK_CARD_STREAM_URL) return json(opts.streamStatus ? opts.streamStatus(++streamCalls) : 200, { success: true });
        return json(opts.webhook?.status ?? 200, opts.webhook?.body ?? { errcode: 0, errmsg: 'ok' });
    };
    return {
        calls,
        fetch: fetchImpl,
        of: (url: string) => calls.filter((call) => call.url === url),
        webhooks: () => calls.filter((call) => call.url === WEBHOOK),
    };
}

function manualTimers() {
    const pending: Array<{ fn: () => void; ms: number; cleared: boolean; fired: boolean }> = [];
    let clock = 5_000_000;
    return {
        timers: {
            setTimeout: (fn: () => void, ms: number) => {
                const entry = { fn, ms, cleared: false, fired: false };
                pending.push(entry);
                return entry;
            },
            clearTimeout: (handle: unknown) => { (handle as { cleared: boolean }).cleared = true; },
        },
        now: () => clock,
        advance: (ms: number) => { clock += ms; },
        live: () => pending.filter((entry) => !entry.cleared && !entry.fired),
        fire() {
            const next = pending.find((entry) => !entry.cleared && !entry.fired)!;
            next.fired = true;
            clock += next.ms;
            next.fn();
            return next.ms;
        },
    };
}

const target = { sessionWebhook: WEBHOOK, title: 'Yulor', conversationId: 'cidGROUP0001', senderStaffId: 'staff001', robotCode: 'dingROBOT01', cardContentKey: 'content' };

describe('sessionWebhook: only DingTalk API hosts over https', () => {
    it('accepts the two DingTalk API hosts and refuses everything else', () => {
        expect(validateDingtalkWebhookUrl(WEBHOOK)).toBe(WEBHOOK);
        expect(validateDingtalkWebhookUrl('https://api.dingtalk.com/v1.0/robot/x')).toBe('https://api.dingtalk.com/v1.0/robot/x');
        for (const bad of [
            'http://oapi.dingtalk.com/robot/sendBySession?session=abc',
            'https://oapi.dingtalk.com.evil.example.test/robot',
            'https://evil.example.test/oapi.dingtalk.com',
            'https://user:pw@oapi.dingtalk.com/robot',
            'https://oapi.dingtalk.com:8443/robot',
            'https://127.0.0.1/robot',
            'https://169.254.169.254/latest/meta-data',
            'https://sub.oapi.dingtalk.com/robot',
            'file:///etc/passwd',
            'javascript:alert(1)',
            '',
            null,
            42,
            { href: WEBHOOK },
        ]) {
            expect(validateDingtalkWebhookUrl(bad), String(bad)).toBeNull();
        }
    });

    it('never calls a non-DingTalk webhook', async () => {
        const dingtalk = fakeDingtalk();
        const sent = await replyViaSessionWebhook({ fetch: dingtalk.fetch }, { sessionWebhook: 'https://internal.example.test/hook', title: 't', text: 'x', isGroup: false });
        expect(sent).toBe(false);
        expect(dingtalk.calls).toHaveLength(0);
    });

    it('sends Markdown, mentioning the sender only in a group, and reports upstream refusals', async () => {
        const dingtalk = fakeDingtalk();
        expect(await replyViaSessionWebhook({ fetch: dingtalk.fetch }, { sessionWebhook: WEBHOOK, title: 'Yulor', text: 'hello', isGroup: true, senderStaffId: 'staff001' })).toBe(true);
        expect(await replyViaSessionWebhook({ fetch: dingtalk.fetch }, { sessionWebhook: WEBHOOK, title: 'Yulor', text: 'hello', isGroup: false, senderStaffId: 'staff001' })).toBe(true);
        expect(dingtalk.calls[0]).toMatchObject({ url: WEBHOOK, method: 'POST', redirect: 'error' });
        expect(dingtalk.calls[0].body).toEqual({ msgtype: 'markdown', markdown: { title: 'Yulor', text: 'hello' }, at: { atUserIds: ['staff001'] } });
        expect(dingtalk.calls[1].body).toEqual({ msgtype: 'markdown', markdown: { title: 'Yulor', text: 'hello' } });
        expect(await replyViaSessionWebhook({ fetch: fakeDingtalk({ webhook: { status: 200, body: { errcode: 310000, errmsg: 'session expired' } } }).fetch }, { sessionWebhook: WEBHOOK, title: 't', text: 'x', isGroup: false })).toBe(false);
        expect(await replyViaSessionWebhook({ fetch: fakeDingtalk({ webhook: { status: 500, body: {} } }).fetch }, { sessionWebhook: WEBHOOK, title: 't', text: 'x', isGroup: false })).toBe(false);
        expect(await replyViaSessionWebhook({ fetch: async () => { throw new Error('ECONNRESET'); } }, { sessionWebhook: WEBHOOK, title: 't', text: 'x', isGroup: false })).toBe(false);
    });
});

describe('AI Card', () => {
    const getAppToken = async () => 'TEST-app-access-token';

    it('creates and delivers into the group or the robot chat with the configured content key', async () => {
        const dingtalk = fakeDingtalk();
        const groupId = await createAndDeliverAiCard({ fetch: dingtalk.fetch, getAppToken }, {
            cardTemplateId: 'tpl-0001.schema', contentKey: 'content', initialText: '…', outTrackId: 'track-1',
            target: { isGroup: true, conversationId: 'cidGROUP0001', senderStaffId: 'staff001', robotCode: 'dingROBOT01' },
        });
        const dmId = await createAndDeliverAiCard({ fetch: dingtalk.fetch, getAppToken }, {
            cardTemplateId: 'tpl-0001.schema', contentKey: 'answer', initialText: '…',
            target: { isGroup: false, conversationId: 'cidDM0001', senderStaffId: 'staff001', robotCode: 'dingROBOT01' },
        });
        expect(groupId).toBe('track-1');
        expect(dmId).toMatch(/^[0-9a-f-]{36}$/);
        expect(DINGTALK_CARD_CREATE_URL).toBe('https://api.dingtalk.com/v1.0/card/instances/createAndDeliver');
        expect(dingtalk.calls[0]).toMatchObject({ url: DINGTALK_CARD_CREATE_URL, method: 'POST' });
        expect(dingtalk.calls[0].headers?.['x-acs-dingtalk-access-token']).toBe('TEST-app-access-token');
        expect(dingtalk.calls[0].body).toMatchObject({
            cardTemplateId: 'tpl-0001.schema',
            outTrackId: 'track-1',
            cardData: { cardParamMap: { content: '…' } },
            callbackType: 'STREAM',
            openSpaceId: 'dtv1.card//IM_GROUP.cidGROUP0001',
            imGroupOpenDeliverModel: { robotCode: 'dingROBOT01' },
        });
        expect(dingtalk.calls[0].body.imRobotOpenDeliverModel).toBeUndefined();
        expect(dingtalk.calls[1].body).toMatchObject({
            cardData: { cardParamMap: { answer: '…' } },
            openSpaceId: 'dtv1.card//IM_ROBOT.staff001',
            imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT', robotCode: 'dingROBOT01' },
        });
        expect(dingtalk.calls[1].body.imGroupOpenDeliverModel).toBeUndefined();
        expect(await createAndDeliverAiCard({ fetch: fakeDingtalk({ createStatus: 400 }).fetch, getAppToken }, {
            cardTemplateId: 'tpl-0001.schema', contentKey: 'content', initialText: '…',
            target: { isGroup: false, conversationId: 'c', senderStaffId: 's', robotCode: 'r' },
        })).toBeNull();
        expect(await createAndDeliverAiCard({ fetch: dingtalk.fetch, getAppToken: async () => { throw new Error('no token'); } }, {
            cardTemplateId: 'tpl-0001.schema', contentKey: 'content', initialText: '…',
            target: { isGroup: false, conversationId: 'c', senderStaffId: 's', robotCode: 'r' },
        })).toBeNull();
    });

    it('streams the full text with PUT /v1.0/card/streaming', async () => {
        const dingtalk = fakeDingtalk();
        expect(await streamAiCard({ fetch: dingtalk.fetch, getAppToken }, { outTrackId: 'track-1', contentKey: 'content', content: 'partial', isFinalize: false })).toBe(true);
        expect(await streamAiCard({ fetch: dingtalk.fetch, getAppToken }, { outTrackId: 'track-1', contentKey: 'content', content: 'final', isFinalize: true, isError: true })).toBe(true);
        expect(DINGTALK_CARD_STREAM_URL).toBe('https://api.dingtalk.com/v1.0/card/streaming');
        expect(dingtalk.calls[0]).toMatchObject({ url: DINGTALK_CARD_STREAM_URL, method: 'PUT' });
        expect(dingtalk.calls[0].body).toMatchObject({ outTrackId: 'track-1', key: 'content', content: 'partial', isFull: true, isFinalize: false, isError: false });
        expect(dingtalk.calls[0].body.guid).toMatch(/^[0-9a-f-]{36}$/);
        expect(dingtalk.calls[1].body).toMatchObject({ content: 'final', isFull: true, isFinalize: true, isError: true });
        expect(dingtalk.calls[1].body.guid).not.toBe(dingtalk.calls[0].body.guid);
    });
});

describe('reply session', () => {
    const getAppToken = async () => 'TEST-app-access-token';

    it('streams on the card with throttling and always flushes the final text', async () => {
        const dingtalk = fakeDingtalk();
        const clock = manualTimers();
        const reply = createBotReplySession({ fetch: dingtalk.fetch, getAppToken, timers: clock.timers, now: clock.now }, { ...target, isGroup: true, cardTemplateId: 'tpl-0001.schema', suffix: '[link](https://yulor.example.test/session/s1)' });
        await reply.start('thinking');
        expect(reply.mode()).toBe('card');
        expect(dingtalk.of(DINGTALK_CARD_CREATE_URL)).toHaveLength(1);

        // Inside the throttle window: nothing is sent yet, one timer waits for the rest of the 450 ms.
        clock.advance(100);
        reply.update('a');
        reply.update('ab');
        reply.update('abc');
        await flush();
        expect(dingtalk.of(DINGTALK_CARD_STREAM_URL)).toHaveLength(0);
        expect(clock.live().map((entry) => entry.ms)).toEqual([350]);
        clock.fire();
        await flush();
        // Only the newest text went out.
        expect(dingtalk.of(DINGTALK_CARD_STREAM_URL).map((call) => call.body.content)).toEqual(['abc\n\n[link](https://yulor.example.test/session/s1)']);
        expect(dingtalk.of(DINGTALK_CARD_STREAM_URL)[0].body.isFinalize).toBe(false);

        // After the window an update goes out at once.
        clock.advance(450);
        reply.update('abcd');
        await flush();
        expect(dingtalk.of(DINGTALK_CARD_STREAM_URL)).toHaveLength(2);

        // A pending update is superseded by the final text, which is finalised on the card.
        reply.update('abcde');
        expect(await reply.finish('final answer')).toBe('card');
        const streamed = dingtalk.of(DINGTALK_CARD_STREAM_URL);
        expect(streamed).toHaveLength(3);
        expect(streamed[2].body).toMatchObject({ content: 'final answer\n\n[link](https://yulor.example.test/session/s1)', isFinalize: true, isError: false });
        expect(clock.live()).toHaveLength(0);
        expect(dingtalk.webhooks()).toHaveLength(0);
        // Finished: nothing more is sent.
        reply.update('late');
        expect(await reply.finish('again')).toBeNull();
        await flush();
        expect(dingtalk.of(DINGTALK_CARD_STREAM_URL)).toHaveLength(3);
    });

    it('answers with one Markdown message when no card template is configured', async () => {
        const dingtalk = fakeDingtalk();
        const reply = createBotReplySession({ fetch: dingtalk.fetch, getAppToken }, { ...target, isGroup: true, cardTemplateId: null });
        await reply.start('thinking');
        expect(reply.mode()).toBe('markdown');
        reply.update('partial');
        await flush();
        expect(dingtalk.calls).toHaveLength(0);
        expect(await reply.finish('final answer')).toBe('markdown');
        expect(dingtalk.calls).toHaveLength(1);
        expect(dingtalk.calls[0].body).toEqual({ msgtype: 'markdown', markdown: { title: 'Yulor', text: 'final answer' }, at: { atUserIds: ['staff001'] } });
    });

    it('falls back to Markdown when the card cannot be created, updated or finalised', async () => {
        // 1. Creation refused.
        const refused = fakeDingtalk({ createStatus: 403 });
        const first = createBotReplySession({ fetch: refused.fetch, getAppToken }, { ...target, isGroup: false, cardTemplateId: 'tpl-0001.schema' });
        await first.start('thinking');
        expect(first.mode()).toBe('markdown');
        expect(await first.finish('answer one')).toBe('markdown');
        expect(refused.webhooks().map((call) => call.body.markdown.text)).toEqual(['answer one']);
        expect(refused.webhooks()[0].body.at).toBeUndefined();

        // 2. A streaming update fails mid-turn.
        const flaky = fakeDingtalk({ streamStatus: () => 500 });
        const clock = manualTimers();
        const second = createBotReplySession({ fetch: flaky.fetch, getAppToken, timers: clock.timers, now: clock.now }, { ...target, isGroup: false, cardTemplateId: 'tpl-0001.schema' });
        await second.start('thinking');
        clock.advance(500);
        second.update('partial');
        await flush();
        expect(second.mode()).toBe('markdown');
        expect(await second.finish('answer two')).toBe('markdown');
        expect(flaky.webhooks().map((call) => call.body.markdown.text)).toEqual(['answer two']);

        // 3. Only the final write fails.
        const lastFails = fakeDingtalk({ streamStatus: () => 502 });
        const third = createBotReplySession({ fetch: lastFails.fetch, getAppToken }, { ...target, isGroup: false, cardTemplateId: 'tpl-0001.schema' });
        await third.start('thinking');
        expect(await third.finish('answer three')).toBe('markdown');
        expect(lastFails.webhooks()).toHaveLength(1);

        // 4. Both channels down: the caller is told, nothing throws.
        const down = fakeDingtalk({ createStatus: 500, webhook: { status: 500, body: {} } });
        const fourth = createBotReplySession({ fetch: down.fetch, getAppToken }, { ...target, isGroup: false, cardTemplateId: 'tpl-0001.schema' });
        await fourth.start('thinking');
        expect(await fourth.finish('answer four')).toBeNull();
    });

    it('bounds a long reply and keeps the web link', () => {
        const link = '[在 Yulor 中查看](https://yulor.example.test/session/s1)';
        expect(boundBotReplyText('  short  ', link)).toBe(`short\n\n${link}`);
        expect(boundBotReplyText('plain')).toBe('plain');
        const bounded = boundBotReplyText('字'.repeat(30_000), link);
        expect(Array.from(bounded).length).toBeLessThanOrEqual(BOT_REPLY_MAX_CHARS);
        expect(Array.from(bounded).length).toBeGreaterThan(BOT_REPLY_MAX_CHARS - 50);
        expect(bounded.endsWith(link)).toBe(true);
        expect(bounded).toContain('已截断');
    });
});
