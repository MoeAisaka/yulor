import { describe, expect, it } from 'vitest';
import type { FetchLike } from './client';
import {
    BOT_REPLY_MAX_CHARS,
    boundBotReplyText,
    createAndDeliverAiCard,
    createBotReplySession,
    DINGTALK_CARD_CREATE_URL,
    DINGTALK_GROUP_SEND_URL,
    DINGTALK_CARD_STREAM_URL,
    DINGTALK_PROACTIVE_DM_URL,
    DINGTALK_CARD_UPDATE_URL,
    createAndDeliverInteractiveCard,
    updateInteractiveCard,
    replyViaSessionWebhook,
    sendProactiveDmMarkdown,
    splitBotReplyChunks,
    streamAiCard,
    validateDingtalkWebhookUrl,
} from './botReply';
import { toDingtalkExternalLinkUrl } from './forwardFormat';

const WEBHOOK = 'https://oapi.dingtalk.com/robot/sendBySession?session=abc123';
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

type Call = { url: string; method?: string; headers?: Record<string, string>; redirect?: string; body: any };

function fakeDingtalk(opts: { createStatus?: number; streamStatus?: (call: number) => number; webhook?: { status: number; body: unknown }; proactiveStatus?: number } = {}) {
    const calls: Call[] = [];
    let streamCalls = 0;
    const fetchImpl: FetchLike = async (url, init) => {
        calls.push({ url, method: init?.method, headers: init?.headers, redirect: init?.redirect, body: init?.body ? JSON.parse(init.body) : null });
        const json = (status: number, body: unknown) => ({ status, ok: status === 200, json: async () => body });
        if (url === DINGTALK_CARD_CREATE_URL) return json(opts.createStatus ?? 200, { success: true });
        if (url === DINGTALK_CARD_STREAM_URL) return json(opts.streamStatus ? opts.streamStatus(++streamCalls) : 200, { success: true });
        if (url === DINGTALK_PROACTIVE_DM_URL) return json(opts.proactiveStatus ?? 200, { processQueryKey: 'q' });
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
        expect(dingtalk.calls[1].body).toMatchObject({ content: 'final', isFull: true, isFinalize: true, isError: false });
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
        // Only the newest text went out, with external-browser pc_slide=false link wrapping.
        const wrappedLink = `[link](${toDingtalkExternalLinkUrl('https://yulor.example.test/session/s1')})`;
        expect(dingtalk.of(DINGTALK_CARD_STREAM_URL).map((call) => call.body.content)).toEqual([`abc\n\n${wrappedLink}`]);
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
        expect(streamed[2].body).toMatchObject({ content: `final answer\n\n${wrappedLink}`, isFinalize: true, isError: false });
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

        // 4. Every channel down (in single chat that includes the robot's own message): the caller is told, nothing throws.
        const down = fakeDingtalk({ createStatus: 500, webhook: { status: 500, body: {} }, proactiveStatus: 500 });
        const fourth = createBotReplySession({ fetch: down.fetch, getAppToken }, { ...target, isGroup: false, cardTemplateId: 'tpl-0001.schema' });
        await fourth.start('thinking');
        expect(await fourth.finish('answer four')).toBeNull();
    });

    it('bounds a long reply and keeps the web link', () => {
        const link = '[在 Yulor 中查看](https://yulor.example.test/session/s1)';
    const wrappedLink = `[在 Yulor 中查看](${toDingtalkExternalLinkUrl('https://yulor.example.test/session/s1')})`;
        expect(boundBotReplyText('  short  ', link)).toBe(`short\n\n${link}`);
        expect(boundBotReplyText('plain')).toBe('plain');
        const bounded = boundBotReplyText('字'.repeat(30_000), link);
        expect(Array.from(bounded).length).toBeLessThanOrEqual(BOT_REPLY_MAX_CHARS);
        expect(Array.from(bounded).length).toBeGreaterThan(BOT_REPLY_MAX_CHARS - 50);
        expect(bounded.endsWith(link)).toBe(true);
        expect(bounded).toContain('已截断');
    });
});

describe('long answers and robot-sent single-chat messages (v2.10.51)', () => {
    const link = '[在 Yulor 中查看](https://yulor.example.test/session/s1)';
    const wrappedLink = `[在 Yulor 中查看](${toDingtalkExternalLinkUrl('https://yulor.example.test/session/s1')})`;
    const paragraphs = (count: number, size = 990) => Array.from({ length: count }, (_, index) => `P${index + 1} ` + 'y'.repeat(size)).join('\n\n');
    const session = (fake: ReturnType<typeof fakeDingtalk>, over: Record<string, unknown> = {}) => createBotReplySession(
        { fetch: fake.fetch, getAppToken: async () => 'TEST-app-token' },
        { sessionWebhook: WEBHOOK, title: 'Yulor', isGroup: false, conversationId: 'cidDM0001', senderStaffId: 'staff001', robotCode: 'dingROBOT01', cardTemplateId: null, cardContentKey: 'content', suffix: link, ...over },
    );
    const proactiveTexts = (fake: ReturnType<typeof fakeDingtalk>) => fake.of(DINGTALK_PROACTIVE_DM_URL).map((call) => JSON.parse(call.body.msgParam).text as string);

    it('splits at paragraph breaks, then line breaks, then mid-line, within the message and chunk limits', () => {
        expect(splitBotReplyChunks('  short  ', link)).toEqual([`short\n\n${link}`]);
        expect(splitBotReplyChunks('', link)).toEqual([boundBotReplyText('', link)]);
        expect(splitBotReplyChunks('one message')).toEqual(['one message']);
        const text = paragraphs(30);
        const chunks = splitBotReplyChunks(text, link);
        expect(chunks).toHaveLength(3);
        expect(chunks.every((chunk) => Array.from(chunk).length <= BOT_REPLY_MAX_CHARS)).toBe(true);
        expect(chunks.slice(0, -1).every((chunk) => chunk.endsWith('y') && !chunk.includes(link))).toBe(true);
        expect(chunks.join('\n\n')).toBe(`${text}\n\n${link}`);
        // Lines without blank lines between them break at a line end; one endless line breaks anywhere.
        const lines = Array.from({ length: 300 }, (_, index) => `L${index} ` + 'z'.repeat(95)).join('\n');
        expect(splitBotReplyChunks(lines).every((chunk) => /z{95}$/.test(chunk))).toBe(true);
        expect(splitBotReplyChunks(lines).join('\n')).toBe(lines);
        const endless = '字'.repeat(30_000);
        expect(splitBotReplyChunks(endless).map((chunk) => Array.from(chunk).length)).toEqual([12_000, 12_000, 6_000]);
        // More than four messages' worth is cut off in the last one, which still ends with the link.
        const capped = splitBotReplyChunks('字'.repeat(80_000), link);
        expect(capped).toHaveLength(4);
        expect(capped[3]).toContain('已截断');
        expect(capped[3].endsWith(link)).toBe(true);
        expect(Array.from(capped[3]).length).toBeLessThanOrEqual(BOT_REPLY_MAX_CHARS);
        expect(splitBotReplyChunks('字'.repeat(80_000), link, 1_000, 2)).toHaveLength(2);
    });

    it('sends one sampleMarkdown message to one member through oToMessages/batchSend, refusing redirects', async () => {
        const fake = fakeDingtalk();
        const deps = { fetch: fake.fetch, getAppToken: async () => 'TEST-app-token' };
        expect(await sendProactiveDmMarkdown(deps, { robotCode: 'dingROBOT01', userId: 'staff001', title: 'Yulor', text: 'hello' })).toBe(true);
        const [call] = fake.of(DINGTALK_PROACTIVE_DM_URL);
        expect(DINGTALK_PROACTIVE_DM_URL).toBe('https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend');
        expect(call.method).toBe('POST');
        expect(call.redirect).toBe('error');
        expect(call.headers?.['x-acs-dingtalk-access-token']).toBe('TEST-app-token');
        expect(call.body).toEqual({ robotCode: 'dingROBOT01', userIds: ['staff001'], msgKey: 'sampleMarkdown', msgParam: JSON.stringify({ title: 'Yulor', text: 'hello' }) });

        expect(await sendProactiveDmMarkdown({ ...deps, fetch: fakeDingtalk({ proactiveStatus: 403 }).fetch }, { robotCode: 'dingROBOT01', userId: 'staff001', title: 'Yulor', text: 'x' })).toBe(false);
        expect(await sendProactiveDmMarkdown({ fetch: fake.fetch, getAppToken: async () => { throw new Error('no token'); } }, { robotCode: 'dingROBOT01', userId: 'staff001', title: 'Yulor', text: 'x' })).toBe(false);
        expect(await sendProactiveDmMarkdown({ ...deps, fetch: async () => { throw new Error('network'); } }, { robotCode: 'dingROBOT01', userId: 'staff001', title: 'Yulor', text: 'x' })).toBe(false);
        const untouched = fakeDingtalk();
        expect(await sendProactiveDmMarkdown({ ...deps, fetch: untouched.fetch }, { robotCode: '', userId: 'staff001', title: 'Yulor', text: 'x' })).toBe(false);
        expect(await sendProactiveDmMarkdown({ ...deps, fetch: untouched.fetch }, { robotCode: 'dingROBOT01', userId: '', title: 'Yulor', text: 'x' })).toBe(false);
        expect(untouched.calls).toHaveLength(0);
    });

    it('single chat: first message on the webhook, the rest sent by the robot, the link on the last', async () => {
        const fake = fakeDingtalk();
        expect(await session(fake).finish(paragraphs(30))).toBe('markdown');
        expect(fake.webhooks()).toHaveLength(1);
        expect(fake.webhooks()[0].body.markdown.text).not.toContain(wrappedLink);
        expect(proactiveTexts(fake)).toHaveLength(2);
        expect(proactiveTexts(fake)[1].endsWith(wrappedLink)).toBe(true);
        expect([fake.webhooks()[0].body.markdown.text, ...proactiveTexts(fake)].join('\n\n')).toBe(`${paragraphs(30)}\n\n${wrappedLink}`);

        // On a healthy card the first message finalises the card.
        const carded = fakeDingtalk();
        const reply = session(carded, { cardTemplateId: 'tpl-1' });
        await reply.start('正在思考…');
        expect(await reply.finish(paragraphs(30))).toBe('card');
        expect(carded.webhooks()).toHaveLength(0);
        expect(carded.of(DINGTALK_CARD_STREAM_URL).filter((call) => call.body.isFinalize)).toHaveLength(1);
        expect(proactiveTexts(carded)).toHaveLength(2);

        // When the robot cannot send a later message, the webhook carries it instead.
        const blocked = fakeDingtalk({ proactiveStatus: 403 });
        expect(await session(blocked).finish(paragraphs(30))).toBe('markdown');
        expect(blocked.webhooks()).toHaveLength(3);
    });

    it('single chat: the robot sends the answer itself when card and webhook both fail', async () => {
        const fake = fakeDingtalk({ createStatus: 500, webhook: { status: 500, body: {} } });
        const reply = session(fake, { cardTemplateId: 'tpl-1' });
        await reply.start('正在思考…');
        expect(await reply.finish('the answer')).toBe('proactive');
        expect(proactiveTexts(fake)).toEqual([`the answer\n\n${wrappedLink}`]);

        const rejected = fakeDingtalk({ webhook: { status: 200, body: { errcode: 310000, errmsg: 'expired' } } });
        expect(await session(rejected).finish('late answer')).toBe('proactive');

        const dead = fakeDingtalk({ webhook: { status: 500, body: {} }, proactiveStatus: 500 });
        expect(await session(dead).finish(paragraphs(30))).toBeNull();
        // Nothing got through, so the later messages are not attempted on their own.
        expect(dead.of(DINGTALK_PROACTIVE_DM_URL)).toHaveLength(1);
    });

    it('group: exactly one message, cut to the limit, and never a robot-sent message', async () => {
        const fake = fakeDingtalk();
        expect(await session(fake, { isGroup: true, conversationId: 'cidGROUP0001' }).finish(paragraphs(30))).toBe('markdown');
        expect(fake.webhooks()).toHaveLength(1);
        expect(fake.webhooks()[0].body.markdown.text).toContain('已截断');
        expect(fake.of(DINGTALK_PROACTIVE_DM_URL)).toHaveLength(0);

        const failing = fakeDingtalk({ createStatus: 500, webhook: { status: 500, body: {} } });
        const reply = session(failing, { isGroup: true, conversationId: 'cidGROUP0001', cardTemplateId: 'tpl-1' });
        await reply.start('正在思考…');
        expect(await reply.finish('answer')).toBeNull();
        expect(failing.of(DINGTALK_PROACTIVE_DM_URL)).toHaveLength(0);

        // P2-B: Group answer with 90 URLs that fits raw (<12k) but would exceed 12k when wrapped stays intact without truncation
        const manyLinks = Array.from({ length: 90 }, (_, i) => `- [报告${i}](https://yulor.example.test/项目/周报/${i})`).join('\n');
        const grpMany = fakeDingtalk();
        expect(await session(grpMany, { isGroup: true, conversationId: 'cidGROUP0001' }).finish(manyLinks)).toBe('markdown');
        const grpText = grpMany.webhooks()[0].body.markdown.text as string;
        expect(grpText).not.toContain('已截断');
        expect(grpText).toContain('报告89');
        expect(grpText.endsWith(wrappedLink)).toBe(true);
    });
});

describe('interactive cards and the AI Card quick-action bar (v2.10.55)', () => {
    const deps = (fake: ReturnType<typeof fakeDingtalk>) => ({ fetch: fake.fetch, getAppToken: async () => 'TEST-app-token' });

    it('passes extra template fields on a single-chat AI Card and forces the bar off in a group', async () => {
        const fake = fakeDingtalk();
        await createAndDeliverAiCard(deps(fake), { cardTemplateId: 'tpl-ai-1.schema', contentKey: 'content', initialText: 'hi', target: { isGroup: false, conversationId: 'cidDM0001', senderStaffId: 'staff001', robotCode: 'dingROBOT01' }, extraParams: { dmBar: '1', content: 'never-overrides' } });
        await createAndDeliverAiCard(deps(fake), { cardTemplateId: 'tpl-ai-1.schema', contentKey: 'content', initialText: 'hi', target: { isGroup: true, conversationId: 'cidGROUP0001', senderStaffId: 'staff001', robotCode: 'dingROBOT01' }, extraParams: { dmBar: '1' } });
        const [direct, grouped] = fake.of(DINGTALK_CARD_CREATE_URL);
        expect(direct.body.cardData.cardParamMap).toEqual({ dmBar: '1', content: 'hi' });
        expect(grouped.body.cardData.cardParamMap).toEqual({ dmBar: '0', content: 'hi' });

        const session = createBotReplySession(deps(fake), { sessionWebhook: WEBHOOK, title: 'Yulor', isGroup: false, conversationId: 'cidDM0001', senderStaffId: 'staff001', robotCode: 'dingROBOT01', cardTemplateId: 'tpl-ai-1.schema', cardContentKey: 'content', extraParams: { dmBar: '1' } });
        expect(session.outTrackId()).toBeNull();
        await session.start('thinking');
        expect(session.outTrackId()).toBe(fake.of(DINGTALK_CARD_CREATE_URL)[2].body.outTrackId);
        expect(fake.of(DINGTALK_CARD_CREATE_URL)[2].body.cardData.cardParamMap).toEqual({ dmBar: '1', content: 'thinking' });
    });

    it('delivers an interactive control card into single chat only, with STREAM callbacks and no redirects', async () => {
        const fake = fakeDingtalk();
        const params = { title: 'Yulor 控制台', body: 'x', b0: '切换会话', c0: 'gray' };
        const id = await createAndDeliverInteractiveCard(deps(fake), { cardTemplateId: 'tpl-ctrl-1.schema', cardParamMap: params, target: { senderStaffId: 'staff001', robotCode: 'dingROBOT01' } });
        const [call] = fake.of(DINGTALK_CARD_CREATE_URL);
        expect(id).toBe(call.body.outTrackId);
        expect(call.redirect).toBe('error');
        expect(call.headers?.['x-acs-dingtalk-access-token']).toBe('TEST-app-token');
        expect(call.body).toMatchObject({
            cardTemplateId: 'tpl-ctrl-1.schema', callbackType: 'STREAM', userIdType: 1, cardData: { cardParamMap: params },
            openSpaceId: 'dtv1.card//IM_ROBOT.staff001', imRobotOpenSpaceModel: { supportForward: true }, imRobotOpenDeliverModel: { spaceType: 'IM_ROBOT', robotCode: 'dingROBOT01' },
        });
        expect(JSON.stringify(call.body)).not.toContain('IM_GROUP');
        expect(await createAndDeliverInteractiveCard(deps(fakeDingtalk({ createStatus: 500 })), { cardTemplateId: 'tpl-ctrl-1.schema', cardParamMap: params, target: { senderStaffId: 'staff001', robotCode: 'dingROBOT01' } })).toBeNull();
        const untouched = fakeDingtalk();
        expect(await createAndDeliverInteractiveCard(deps(untouched), { cardTemplateId: 'tpl-ctrl-1.schema', cardParamMap: params, target: { senderStaffId: '', robotCode: 'dingROBOT01' } })).toBeNull();
        expect(untouched.calls).toHaveLength(0);
    });

    it('updates a delivered card in place by key with PUT /v1.0/card/instances', async () => {
        const fake = fakeDingtalk();
        expect(DINGTALK_CARD_UPDATE_URL).toBe('https://api.dingtalk.com/v1.0/card/instances');
        expect(await updateInteractiveCard(deps(fake), { outTrackId: 'track-1', cardParamMap: { title: '模型已切换' } })).toBe(true);
        const [call] = fake.calls;
        expect(call).toMatchObject({ url: DINGTALK_CARD_UPDATE_URL, method: 'PUT', redirect: 'error' });
        expect(call.body).toEqual({ outTrackId: 'track-1', userIdType: 1, cardData: { cardParamMap: { title: '模型已切换' } }, cardUpdateOptions: { updateCardDataByKey: true } });
        expect(await updateInteractiveCard({ fetch: fake.fetch, getAppToken: async () => { throw new Error('no'); } }, { outTrackId: 't', cardParamMap: {} })).toBe(false);
        expect(await updateInteractiveCard({ fetch: async () => ({ status: 404, ok: false, json: async () => ({}) }), getAppToken: async () => 't' }, { outTrackId: 't', cardParamMap: {} })).toBe(false);
    });
});

describe('bounded proactive fallback', () => {
    const getAppToken = async () => 'test-only';
    const answer = '🌸'.repeat(BOT_REPLY_MAX_CHARS * 2 + 1);
    it('treats explicit card and webhook business refusals as failures even on HTTP 200', async () => {
        const fake = fakeDingtalk();
        const fetch: FetchLike = async (url, init) => {
            const result = await fake.fetch(url, init);
            if (url === DINGTALK_CARD_STREAM_URL) return { ...result, json: async () => ({ success: false }) };
            if (url === WEBHOOK) return { ...result, json: async () => ({ errcode: 310000 }) };
            return result;
        };
        const reply = createBotReplySession({ fetch, getAppToken, allowGroupSend: () => true },
            { ...target, isGroup: true, cardTemplateId: 'tpl' });
        await reply.start('处理中');
        expect(await reply.finish('完整结果')).toBe('proactive');
        expect(fake.calls.map(c => c.url)).toEqual([DINGTALK_CARD_CREATE_URL, DINGTALK_CARD_STREAM_URL, WEBHOOK, DINGTALK_GROUP_SEND_URL]);
    });

    it('delivers the whole group conclusion in code-point safe chunks and never calls the DM endpoint', async () => {
        const fake = fakeDingtalk();
        const reply = createBotReplySession({ fetch: fake.fetch, getAppToken, allowGroupSend: () => true },
            { ...target, sessionWebhook: null, isGroup: true, cardTemplateId: null });
        expect(await reply.finish(answer)).toBe('proactive');
        expect(fake.calls.map(c => c.url)).toEqual(Array(3).fill(DINGTALK_GROUP_SEND_URL));
        const parts = fake.calls.map(c => JSON.parse(c.body.msgParam).text as string);
        expect(parts.map(s => Array.from(s).length)).toEqual([BOT_REPLY_MAX_CHARS, BOT_REPLY_MAX_CHARS, 1]);
        expect(parts.join('')).toBe(answer);
    });

    it('revalidates permission after each token acquisition and suppresses the notice after revocation', async () => {
        const fake = fakeDingtalk();
        let count = 0;
        const reply = createBotReplySession({ fetch: fake.fetch, allowGroupSend: () => count < 2,
            getAppToken: async () => { count++; return 'test-only'; } },
            { ...target, sessionWebhook: null, isGroup: true, cardTemplateId: null });
        expect(await reply.finish(answer)).toBeNull();
        expect(fake.calls.map(c => c.url)).toEqual([DINGTALK_GROUP_SEND_URL]);
    });

    it.each([true, false])('stops at the first missing segment with a short Chinese notice and sanitized logs (group=%s)', async isGroup => {
        const fake = fakeDingtalk();
        const logs: string[] = [];
        let sends = 0;
        const fetch: FetchLike = async (url, init) => {
            if (url === WEBHOOK) throw new Error('private upstream diagnostics');
            const response = await fake.fetch(url, init);
            if (++sends === 2) return { status: 403, ok: false, json: async () => ({ code: 'private-data' }) };
            return response;
        };
        const reply = createBotReplySession({ fetch, getAppToken, allowGroupSend: () => true, log: text => logs.push(text) },
            { ...target, isGroup, cardTemplateId: null });
        expect(await reply.finish(answer)).toBeNull();
        expect(fake.calls).toHaveLength(3);
        expect(JSON.parse(fake.calls[2].body.msgParam).text).toContain('第 2/3 段发送失败');
        expect(logs).toEqual(['DingTalk robot stage=reply code=chunk_failed part=2 total=3']);
    });
});
