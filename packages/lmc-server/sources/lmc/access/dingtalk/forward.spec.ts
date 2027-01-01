import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    DINGTALK_GROUP_SEND_URL,
    DINGTALK_MEDIA_UPLOAD_URL,
    DINGTALK_PROACTIVE_DM_URL,
    sendProactiveDmMessage,
    sendProactiveGroupMessage,
    uploadDingtalkRobotMedia,
    type DingtalkMediaFetchLike,
} from './botReply';
import {
    classifyDingtalkForwardFile,
    convertMarkdownTablesForDingtalk,
    detectSensitiveForwardHints,
    formatMarkdownForDingtalk,
    packSingleFileAsZip,
    sanitizeBotReplyMarkdownForDingtalk,
    toDingtalkExternalLinkUrl,
    wrapDingtalkExternalLinks,
} from './forwardFormat';
import {
    registerDingtalkForwardRoutes,
    type DingtalkForwardActor,
    type DingtalkForwardChannelRuntime,
    type DingtalkForwardColleague,
} from './forwardRoutes';
import { resetDingtalkForwardStoreForTests } from './forwardStore';

const ORIGIN = 'https://yulor.example.test';
const ASSET_UUID_1 = '11111111-1111-4111-8111-111111111111';
const ASSET_UUID_2 = '22222222-2222-4222-8222-222222222222';
const PNG_BYTES = Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x10,
]);
const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');

function extractFirstZipEntry(zip: Buffer): { name: string; content: Buffer } {
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    const flags = zip.readUInt16LE(6);
    expect(flags & 0x0800).toBe(0x0800);
    const method = zip.readUInt16LE(8);
    const compSize = zip.readUInt32LE(18);
    const nameLen = zip.readUInt16LE(26);
    const extraLen = zip.readUInt16LE(28);
    const name = zip.subarray(30, 30 + nameLen).toString('utf8');
    const dataStart = 30 + nameLen + extraLen;
    const raw = zip.subarray(dataStart, dataStart + compSize);
    const content = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    return { name, content };
}

describe('dingtalk forward formatting & zip packaging', () => {
    it('packs arbitrary UTF-8 files into a valid single-entry PKZIP archive', () => {
        const text = '标题,数值\n测试项目,12345\n'.repeat(20);
        const zip = packSingleFileAsZip('周报汇总.csv', new TextEncoder().encode(text));
        const extracted = extractFirstZipEntry(zip);
        expect(extracted.name).toBe('周报汇总.csv');
        expect(extracted.content.toString('utf8')).toBe(text);
    });

    it('classifies PNG as image, PDF as direct file, and Markdown/CSV as auto-zipped file', () => {
        const img = classifyDingtalkForwardFile(PNG_BYTES, 'chart.png');
        expect(img).toMatchObject({ uploadType: 'image', msgKind: 'image', fileType: 'png', zipped: false });

        const pdf = classifyDingtalkForwardFile(PDF_BYTES, '季度汇报.pdf');
        expect(pdf).toMatchObject({ uploadType: 'file', msgKind: 'file', fileType: 'pdf', zipped: false });

        const md = classifyDingtalkForwardFile(new TextEncoder().encode('# 结论\n一切正常'), '分析报告.md');
        expect(md).toMatchObject({
            uploadType: 'file',
            msgKind: 'file',
            uploadName: '分析报告.zip',
            originalName: '分析报告.md',
            fileType: 'zip',
            zipped: true,
        });
        expect(extractFirstZipEntry(Buffer.from(md.bytes)).name).toBe('分析报告.md');

        // Spoofed extension with plain text bytes must not bypass magic verification -> safely zipped.
        const fakePdf = classifyDingtalkForwardFile(new TextEncoder().encode('not a pdf'), 'fake.pdf');
        expect(fakePdf.zipped).toBe(true);
        expect(fakePdf.fileType).toBe('zip');
    });

    it('converts GFM pipe tables into mobile-friendly lists while keeping code-fenced tables intact', () => {
        const md = [
            '### 指标对比',
            '| 模块 | 今日 | 昨日 |',
            '| --- | ---: | ---: |',
            '| 订单 | 120 | 100 |',
            '| 转化 | 4.5% | 4.1% |',
            '',
            '```markdown',
            '| raw | keep |',
            '| --- | --- |',
            '| a | b |',
            '```',
        ].join('\n');
        const out = convertMarkdownTablesForDingtalk(md);
        expect(out).toContain('- **订单**：今日：120 ｜ 昨日：100');
        expect(out).toContain('- **转化**：今日：4.5% ｜ 昨日：4.1%');
        expect(out).toContain('| raw | keep |');
    });

    it('formats attribution, note, tone spans, lmc-ui blocks, and rewrites internal saved-file links', () => {
        const formatted = formatMarkdownForDingtalk({
            markdown: [
                '## 运营复盘',
                '核心指标 <span data-tone="success">增长 18%</span>。',
                `下载查看：[完整报表](https://yulor.internal/saved-files/${ASSET_UUID_1})`,
                `未附带文件：[草稿](/saved-files/${ASSET_UUID_2})`,
                '```lmc-ui',
                '{"type":"chart"}',
                '```',
            ].join('\n\n'),
            senderName: '张敏',
            senderDepartment: '产品部',
            note: '麻烦今天下午评审前过一下',
            attachedFiles: [{ assetId: ASSET_UUID_1, name: '完整报表.xlsx', originalName: '完整报表.xlsx', zipped: false }],
        });
        expect(formatted.title).toBe('运营复盘');
        expect(formatted.chunks).toHaveLength(1);
        const text = formatted.chunks[0];
        expect(text).toContain('**张敏 · 产品部** 通过 Yulor 转发');
        expect(text).toContain('留言：麻烦今天下午评审前过一下');
        expect(text).toContain('**增长 18%**');
        expect(text).toContain('📎 附件《完整报表.xlsx》（已随消息以钉钉文件发送）');
        expect(text).toContain('📎 《草稿》（未随本次转发附带，可在 Yulor 内查看）');
        expect(text).toContain('[交互式可视化面板已略');
        expect(text).not.toContain('yulor.internal');
    });

    it('builds a clean cover message in files_only mode and flags sensitive hints', () => {
        const formatted = formatMarkdownForDingtalk({
            markdown: '',
            senderName: '李明',
            contentMode: 'files_only',
            note: '发你原表格',
            attachedFiles: [{ name: '数据.zip', originalName: '数据.csv', zipped: true }],
        });
        expect(formatted.chunks[0]).toContain('已转发 1 个文件');
        expect(formatted.chunks[0]).toContain('数据.csv（已打包为 数据.zip）');

        const hints = detectSensitiveForwardHints('本文件为内部绝密薪资明细，手机号 13800138000', ['营收明细.xlsx']);
        expect(hints.length).toBeGreaterThanOrEqual(3);
    });

    it('strips complete and streaming inline composer prediction tags from forwards and bot replies while keeping fenced examples', () => {
        const md = [
            '已经完成分析。',
            '```html',
            '<!-- yulor-next: 代码示例保留 -->',
            '```',
            '<!-- yulor-next: 帮我同步到团队 -->',
        ].join('\n');
        const forwarded = formatMarkdownForDingtalk({
            markdown: md,
            senderName: '张敏',
        });
        expect(forwarded.chunks[0]).toContain('<!-- yulor-next: 代码示例保留 -->');
        expect(forwarded.chunks[0]).not.toContain('帮我同步到团队');

        const botFinal = sanitizeBotReplyMarkdownForDingtalk(md, { streaming: false });
        expect(botFinal).toContain('<!-- yulor-next: 代码示例保留 -->');
        expect(botFinal).not.toContain('帮我同步到团队');

        expect(sanitizeBotReplyMarkdownForDingtalk('正在总结中。\n<!-- yulor-next: 帮我继续', { streaming: true })).toBe('正在总结中。');
        expect(sanitizeBotReplyMarkdownForDingtalk('正在总结中。\n<!-', { streaming: true })).toBe('正在总结中。');
    });
});

describe('botReply media upload and group proactive messaging', () => {
    it('uploads media and sends DM/group messages through DingTalk Open APIs', async () => {
        const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: unknown }> = [];
        const fetchMock: DingtalkMediaFetchLike = async (url, init) => {
            calls.push({ url, method: init?.method, headers: init?.headers, body: init?.body });
            if (url.startsWith(DINGTALK_MEDIA_UPLOAD_URL)) {
                return { status: 200, ok: true, json: async () => ({ errcode: 0, media_id: '@lADP_IMG_001' }) };
            }
            return { status: 200, ok: true, json: async () => ({ processQueryKey: 'pqk-1' }) };
        };
        const deps = { fetch: fetchMock, getAppToken: async () => 'app-token-secret' };

        const uploaded = await uploadDingtalkRobotMedia(deps, {
            type: 'image',
            fileName: 'chart.png',
            mimeType: 'image/png',
            bytes: PNG_BYTES,
        });
        expect(uploaded).toEqual({ ok: true, mediaId: '@lADP_IMG_001' });
        expect(calls[0].url).toContain('type=image');
        expect(calls[0].body).toBeInstanceOf(FormData);

        const dmRes = await sendProactiveDmMessage(deps, {
            robotCode: 'dingROBOT01',
            userId: 'staff001',
            msgKey: 'sampleImageMsg',
            msgParam: { photoURL: '@lADP_IMG_001' },
        });
        expect(dmRes).toEqual({ ok: true });
        expect(calls[1].url).toBe(DINGTALK_PROACTIVE_DM_URL);
        expect(JSON.parse(String(calls[1].body))).toEqual({
            robotCode: 'dingROBOT01',
            userIds: ['staff001'],
            msgKey: 'sampleImageMsg',
            msgParam: JSON.stringify({ photoURL: '@lADP_IMG_001' }),
        });

        const grpRes = await sendProactiveGroupMessage(deps, {
            robotCode: 'dingROBOT01',
            openConversationId: 'cidGROUP01',
            msgKey: 'sampleFile',
            msgParam: { mediaId: '@lALP_FILE_01', fileName: 'report.pdf', fileType: 'pdf' },
        });
        expect(grpRes).toEqual({ ok: true });
        expect(calls[2].url).toBe(DINGTALK_GROUP_SEND_URL);
        expect(JSON.parse(String(calls[2].body))).toEqual({
            robotCode: 'dingROBOT01',
            openConversationId: 'cidGROUP01',
            msgKey: 'sampleFile',
            msgParam: JSON.stringify({ mediaId: '@lALP_FILE_01', fileName: 'report.pdf', fileType: 'pdf' }),
        });
    });
});

describe('dingtalk forward routes end-to-end', () => {
    let dir: string;
    const prevDataDir = process.env.DATA_DIR;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'lmc-dt-forward-'));
        process.env.DATA_DIR = dir;
        resetDingtalkForwardStoreForTests();
    });

    afterEach(() => {
        resetDingtalkForwardStoreForTests();
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        rmSync(dir, { recursive: true, force: true });
    });

    function createHarness(opts?: {
        failStaffIds?: Set<string>;
        failGroupIds?: Set<string>;
        allowGroup?: boolean;
        personalOnly?: boolean;
        personalCorpId?: string;
    }) {
        const app = Fastify();
        const sentCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
        const audits: Array<{ actorId: string; targetId: string; action: string; after?: Record<string, unknown> }> = [];

        const actors = new Map<string, DingtalkForwardActor>([
            ['acct-alice', {
                id: 'acct-alice',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '张敏',
                department: '产品部',
                companyBotAllowed: !opts?.personalOnly,
                personalBotAllowed: true,
                dingtalkUserId: 'staff-alice',
                dingtalkCorpId: 'corp-1',
            }],
            ['acct-bob', {
                id: 'acct-bob',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '李明',
                department: '研发部',
                companyBotAllowed: true,
                personalBotAllowed: false,
                dingtalkUserId: 'staff-bob',
                dingtalkCorpId: 'corp-1',
            }],
            ['acct-unbound', {
                id: 'acct-unbound',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '未绑定成员',
                department: null,
                companyBotAllowed: true,
                personalBotAllowed: false,
                dingtalkUserId: null,
                dingtalkCorpId: null,
            }],
            ['acct-nobot', {
                id: 'acct-nobot',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '无机器人权限',
                department: null,
                companyBotAllowed: false,
                personalBotAllowed: false,
                dingtalkUserId: 'staff-nobot',
                dingtalkCorpId: 'corp-1',
            }],
        ]);

        const colleagues: DingtalkForwardColleague[] = [
            { accountId: 'acct-alice', username: 'alice', displayName: '张敏', department: '产品部', avatarUrl: 'https://yulor.example.test/a.png', dingtalkUserId: 'staff-alice' },
            { accountId: 'acct-bob', username: 'bob', displayName: '李明', department: '研发部', avatarUrl: null, dingtalkUserId: 'staff-bob' },
        ];

        const companyChannel: DingtalkForwardChannelRuntime = {
            robotCode: 'dingCOMP01',
            corpId: 'corp-1',
            getAppToken: async () => 'comp-token',
            allowGroup: opts?.allowGroup ?? true,
            allowedGroups: [
                { conversationId: 'cidCOMPGRP01', label: '产品研发协同群' },
            ],
        };
        const personalChannelAlice: DingtalkForwardChannelRuntime = {
            robotCode: 'dingPERS01',
            corpId: opts?.personalCorpId ?? 'corp-1',
            getAppToken: async () => 'pers-token',
            allowGroup: true,
            allowedGroups: [
                { conversationId: 'cidPERSGRP01', label: '成员专属项目群' },
            ],
        };

        let mediaSeq = 0;
        const fetchMock: DingtalkMediaFetchLike = async (url, init) => {
            if (url.startsWith(DINGTALK_MEDIA_UPLOAD_URL)) {
                mediaSeq += 1;
                return { status: 200, ok: true, json: async () => ({ errcode: 0, media_id: `@lAD_MEDIA_${mediaSeq}` }) };
            }
            const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
            sentCalls.push({ url, body: parsed });
            if (url === DINGTALK_PROACTIVE_DM_URL) {
                const uid = Array.isArray(parsed.userIds) ? String(parsed.userIds[0]) : '';
                if (opts?.failStaffIds?.has(uid)) {
                    return { status: 403, ok: false, json: async () => ({ code: 'Forbidden.AccessDenied' }) };
                }
            }
            if (url === DINGTALK_GROUP_SEND_URL) {
                const cid = String(parsed.openConversationId ?? '');
                if (opts?.failGroupIds?.has(cid)) {
                    return { status: 400, ok: false, json: async () => ({ code: 'InvalidConversation' }) };
                }
            }
            return { status: 200, ok: true, json: async () => ({ processQueryKey: 'ok' }) };
        };

        registerDingtalkForwardRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token) => {
                if (token === 'web:alice') return { userId: 'acct-alice', kind: 'web' };
                if (token === 'web:bob') return { userId: 'acct-bob', kind: 'web' };
                if (token === 'web:unbound') return { userId: 'acct-unbound', kind: 'web' };
                if (token === 'web:nobot') return { userId: 'acct-nobot', kind: 'web' };
                if (token === 'session:alice') return { userId: 'acct-alice', kind: 'session' };
                return null;
            },
            multiAccountEnabled: () => true,
            fetch: fetchMock,
            companyChannel: () => opts?.personalOnly ? null : companyChannel,
            personalChannel: async (accountId) => (accountId === 'acct-alice' ? personalChannelAlice : null),
            loadActor: async (accountId) => actors.get(accountId) ?? null,
            listColleagues: async () => colleagues,
            canReadSession: async (accountId, sessionId) => sessionId === 'sess-shared' || (accountId === 'acct-alice' && sessionId === 'sess-alice'),
            canReadFile: async (accountId, assetId) => accountId === 'acct-alice' && assetId === ASSET_UUID_1,
            audit: async (entry) => { audits.push(entry); },
        });

        return { app, sentCalls, audits };
    }

    it.each(['corp-1', 'wrong-corp'])('checks personal-only forwarding and excludes company recipients (%s)', async personalCorpId => {
        const { app, sentCalls } = createHarness({ personalOnly: true, personalCorpId });
        const headers = { authorization: 'Bearer web:alice', origin: ORIGIN };
        const targets = (await app.inject({ method: 'GET', url: '/v1/lmc/dingtalk/forward/targets', headers })).json();
        expect(targets.sender.selfTarget).toBeNull();
        expect(targets.colleagues).toEqual([]);
        expect(targets.groups.map((g: { channel: string }) => g.channel)).toEqual(personalCorpId === 'corp-1' ? ['personal'] : []);
        const send = (kind: string, channel: string, id: string) => app.inject({
            method: 'POST', url: '/v1/lmc/dingtalk/forward', headers, payload: {
                sessionId: 'sess-alice', messageId: 'm1', contentMode: 'full', markdown: 'hello',
                recipients: [{ kind, channel, id }],
            },
        });
        expect((await send('user', 'company', 'acct-alice')).statusCode).toBe(403);
        expect((await send('user', 'personal', 'acct-alice')).statusCode).toBe(400);
        expect(sentCalls).toHaveLength(0);
        const response = await send('group', 'personal', 'cidPERSGRP01');
        expect(response.statusCode).toBe(personalCorpId === 'corp-1' ? 200 : 409);
        expect(sentCalls).toHaveLength(personalCorpId === 'corp-1' ? 1 : 0);
        await app.close();
    });

    it('rejects session tokens, wrong origin, unbound users, and unauthorized sessions/files', async () => {
        const { app } = createHarness();
        await app.ready();

        // Session token refused
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/dingtalk/forward/targets',
            headers: { authorization: 'Bearer session:alice' },
        })).statusCode).toBe(401);

        // Wrong origin refused
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/dingtalk/forward/targets',
            headers: { authorization: 'Bearer web:alice', origin: 'https://evil.example' },
        })).statusCode).toBe(403);

        // Unbound user sees available=false on targets and 403 on forward/upload
        const unboundTargets = await app.inject({
            method: 'GET',
            url: '/v1/lmc/dingtalk/forward/targets',
            headers: { authorization: 'Bearer web:unbound' },
        });
        expect(unboundTargets.statusCode).toBe(200);
        expect(unboundTargets.json()).toMatchObject({ available: false, unavailableCode: 'dingtalk_not_bound' });

        // companyBot revoked user gets 403 on send
        const nobotSend = await app.inject({
            method: 'POST',
            url: '/v1/lmc/dingtalk/forward',
            headers: { authorization: 'Bearer web:nobot', origin: ORIGIN },
            payload: {
                sessionId: 'sess-shared',
                messageId: 'msg-1',
                contentMode: 'full',
                markdown: 'hello',
                recipients: [{ kind: 'user', id: 'acct-bob' }],
            },
        });
        expect(nobotSend.statusCode).toBe(403);
        expect(nobotSend.json().code).toBe('company_bot_not_allowed');

        // Bob cannot read Alice's private session receipts or upload against Alice's file
        expect((await app.inject({
            method: 'GET',
            url: '/v1/lmc/dingtalk/forward/receipts?sessionId=sess-alice',
            headers: { authorization: 'Bearer web:bob' },
        })).statusCode).toBe(404);

        expect((await app.inject({
            method: 'POST',
            url: `/v1/lmc/dingtalk/forward/upload?sessionId=sess-shared&name=secret.pdf&assetId=${ASSET_UUID_1}`,
            headers: { authorization: 'Bearer web:bob', 'content-type': 'application/octet-stream', origin: ORIGIN },
            payload: Buffer.from(PDF_BYTES),
        })).statusCode).toBe(404);
    });

    it('lists colleagues without raw staffIds, uploads files, delivers to colleague + group, and persists receipts per account', async () => {
        const { app, sentCalls, audits } = createHarness();
        await app.ready();

        const targetsRes = await app.inject({
            method: 'GET',
            url: '/v1/lmc/dingtalk/forward/targets',
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(targetsRes.statusCode).toBe(200);
        const targets = targetsRes.json();
        expect(targets.available).toBe(true);
        expect(JSON.stringify(targets)).not.toContain('staff-alice');
        expect(JSON.stringify(targets)).not.toContain('staff-bob');
        expect(targets.colleagues.map((c: { id: string }) => c.id)).toEqual(['acct-alice', 'acct-bob']);
        expect(targets.groups.map((g: { id: string; channel: string }) => `${g.channel}:${g.id}`)).toEqual([
            'company:cidCOMPGRP01',
            'personal:cidPERSGRP01',
        ]);

        // Upload a PDF for company channel
        const uploadRes = await app.inject({
            method: 'POST',
            url: `/v1/lmc/dingtalk/forward/upload?sessionId=sess-shared&name=周报.pdf&assetId=${ASSET_UUID_1}&channel=company`,
            headers: { authorization: 'Bearer web:alice', 'content-type': 'application/octet-stream', origin: ORIGIN },
            payload: Buffer.from(PDF_BYTES),
        });
        expect(uploadRes.statusCode).toBe(200);
        const upload = uploadRes.json();
        expect(upload).toMatchObject({ fileName: '周报.pdf', fileType: 'pdf', msgKind: 'file', zipped: false });

        // Bob cannot reuse Alice's uploadToken
        const stolenRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/dingtalk/forward',
            headers: { authorization: 'Bearer web:bob', origin: ORIGIN },
            payload: {
                sessionId: 'sess-shared',
                messageId: 'msg-1',
                contentMode: 'files_only',
                recipients: [{ kind: 'user', id: 'acct-bob' }],
                uploads: [{ uploadToken: upload.uploadToken, assetId: ASSET_UUID_1 }],
            },
        });
        expect(stolenRes.statusCode).toBe(400);
        expect(stolenRes.json().code).toBe('upload_token_invalid');

        // Alice forwards reply + PDF to colleague Bob and company group
        const sendRes = await app.inject({
            method: 'POST',
            url: '/v1/lmc/dingtalk/forward',
            headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
            payload: {
                sessionId: 'sess-shared',
                messageId: 'msg-1',
                contentMode: 'full',
                markdown: '### 本周结论\n| 项目 | 状态 |\n| --- | --- |\n| 钉钉转发 | 完成 |',
                note: '请查收',
                recipients: [
                    { kind: 'user', id: 'acct-bob' },
                    { kind: 'group', id: 'cidCOMPGRP01', channel: 'company' },
                ],
                uploads: [{ uploadToken: upload.uploadToken, assetId: ASSET_UUID_1 }],
            },
        });
        expect(sendRes.statusCode).toBe(200);
        const { receipt } = sendRes.json();
        expect(receipt.recipients).toHaveLength(2);
        expect(receipt.recipients.every((r: { status: string; filesSentCount: number }) => r.status === 'sent' && r.filesSentCount === 1)).toBe(true);
        expect(receipt.fileNames).toEqual(['周报.pdf']);

        // Verify both DM and group received markdown + sampleFile
        expect(sentCalls.some((c) => c.url === DINGTALK_PROACTIVE_DM_URL && c.body.msgKey === 'sampleMarkdown')).toBe(true);
        expect(sentCalls.some((c) => c.url === DINGTALK_PROACTIVE_DM_URL && c.body.msgKey === 'sampleFile')).toBe(true);
        expect(sentCalls.some((c) => c.url === DINGTALK_GROUP_SEND_URL && c.body.msgKey === 'sampleMarkdown')).toBe(true);
        expect(sentCalls.some((c) => c.url === DINGTALK_GROUP_SEND_URL && c.body.msgKey === 'sampleFile')).toBe(true);

        // Receipts persist for Alice and stay hidden from Bob even on the same shared session
        const aliceReceipts = await app.inject({
            method: 'GET',
            url: '/v1/lmc/dingtalk/forward/receipts?sessionId=sess-shared',
            headers: { authorization: 'Bearer web:alice' },
        });
        expect(aliceReceipts.json().receipts).toHaveLength(1);

        const bobReceipts = await app.inject({
            method: 'GET',
            url: '/v1/lmc/dingtalk/forward/receipts?sessionId=sess-shared',
            headers: { authorization: 'Bearer web:bob' },
        });
        expect(bobReceipts.json().receipts).toHaveLength(0);

        // Recent targets now list Bob and the company group
        const targetsAfter = (await app.inject({
            method: 'GET',
            url: '/v1/lmc/dingtalk/forward/targets',
            headers: { authorization: 'Bearer web:alice' },
        })).json();
        expect(targetsAfter.recent).toHaveLength(2);

        // Audit record has counts only, never message body
        expect(audits).toHaveLength(1);
        expect(audits[0].action).toBe('dingtalk.forward.send');
        expect(JSON.stringify(audits[0])).not.toContain('本周结论');
    });

    it('reports per-recipient partial failure cleanly without failing healthy recipients', async () => {
        const { app } = createHarness({ failGroupIds: new Set(['cidCOMPGRP01']) });
        await app.ready();

        const res = await app.inject({
            method: 'POST',
            url: '/v1/lmc/dingtalk/forward',
            headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
            payload: {
                sessionId: 'sess-shared',
                messageId: 'msg-2',
                contentMode: 'excerpt',
                markdown: '关键结论摘录',
                recipients: [
                    { kind: 'user', id: 'acct-bob' },
                    { kind: 'group', id: 'cidCOMPGRP01', channel: 'company' },
                    { kind: 'group', id: 'cidUNALLOWED', channel: 'company' },
                ],
            },
        });
        expect(res.statusCode).toBe(200);
        const { receipt } = res.json();
        expect(receipt.recipients[0]).toMatchObject({ id: 'acct-bob', status: 'sent', textSent: true });
        expect(receipt.recipients[1]).toMatchObject({ id: 'cidCOMPGRP01', status: 'failed', errorCode: 'dingtalk_InvalidConversation' });
        expect(receipt.recipients[2]).toMatchObject({ id: 'cidUNALLOWED', status: 'failed', errorCode: 'group_not_allowed' });
    });

    it('handles P2-1..P2-5 and P3 security/correctness regressions', async () => {
        // P2-3: 36,000-char adversarial <details><summary> input completes in < 50ms (O(n) linear)
        const evilDetails = '<details><summary>'.repeat(1000) + '</summary>'.repeat(1800);
        const t0 = performance.now();
        formatMarkdownForDingtalk({ markdown: evilDetails, senderName: '张敏' });
        expect(performance.now() - t0).toBeLessThan(50);

        // P2-4 & P3-6 & P3-7: yulor-recommend, <options>, code-fence preservation, Windows path & single-hyphen table
        const rich = formatMarkdownForDingtalk({
            markdown: [
                '```yulor-recommend',
                '{"items":[{"id":"sql-data-query","name":"数据查询工具","reason":"直连明细表"}]}',
                '```',
                '<options><option>继续推进</option><option>暂缓</option></options>',
                '| 路径 | 说明 |',
                '| - | - |',
                '| C:\\Users\\demo | 保留反斜杠 |',
                '```html',
                '<span data-tone="accent">keep-raw-code</span>',
                '<details><summary>raw</summary>inside-code</details>',
                '```',
            ].join('\n'),
            senderName: '李明',
        });
        expect(rich.chunks[0]).toContain('**推荐能力**');
        expect(rich.chunks[0]).toContain('- 数据查询工具：直连明细表');
        expect(rich.chunks[0]).toContain('- 继续推进');
        expect(rich.chunks[0]).toContain('C:\\Users\\demo');
        expect(rich.chunks[0]).toContain('<span data-tone="accent">keep-raw-code</span>');
        expect(rich.chunks[0]).toContain('<details><summary>raw</summary>inside-code</details>');

        // P3-e & P3-f: Turkish dotted İ before <details> (no lowerCase index drift) + <details> wrapping a fenced code block
        const wrappedDetails = formatMarkdownForDingtalk({
            markdown: [
                'İSTANBUL 前缀 <details><summary>构建日志</summary>',
                '',
                '```sh',
                'npm test',
                '```',
                '',
                '</details>',
            ].join('\n'),
            senderName: '李明',
        });
        expect(wrappedDetails.chunks[0]).toContain('İSTANBUL 前缀');
        expect(wrappedDetails.chunks[0]).toContain('**构建日志**');
        expect(wrappedDetails.chunks[0]).toContain('```sh\nnpm test\n```');
        expect(wrappedDetails.chunks[0]).not.toContain('<details');
        expect(wrappedDetails.chunks[0]).not.toContain('</details>');

        // P3-1 & P3-2: unmatched `<details>` in inline code / prose is preserved, and 36k repeated `<details>` stays fast
        const inlineCodeDetails = formatMarkdownForDingtalk({
            markdown: 'Use the `<details>` tag for collapsible HTML.',
            senderName: '李明',
        });
        expect(inlineCodeDetails.chunks[0]).toContain('Use the `<details>` tag for collapsible HTML.');
        const repeatedOpen = '<details>'.repeat(4000);
        const t1 = performance.now();
        formatMarkdownForDingtalk({ markdown: repeatedOpen, senderName: '李明' });
        expect(performance.now() - t1).toBeLessThan(50);

        // O(n) safety on 30k repeated unclosed '[' and 10k unclosed '<span data-tone="accent"' (230KB)
        const repeatedBrackets = '['.repeat(30_000);
        const tBrackets = performance.now();
        formatMarkdownForDingtalk({ markdown: repeatedBrackets, senderName: '李明' });
        expect(performance.now() - tBrackets).toBeLessThan(250);

        const repeatedSpans = '<span data-tone="accent"'.repeat(10_000);
        const tSpans = performance.now();
        formatMarkdownForDingtalk({ markdown: repeatedSpans, senderName: '李明' });
        expect(performance.now() - tSpans).toBeLessThan(250);

        // R2: saved-file URLs glued right after CJK text, colon, or quotes must replace the full origin without leaking internal host
        const gluedUuid = '11111111-2222-3333-4444-555555555555';
        const glued = formatMarkdownForDingtalk({
            markdown: `详情见https://intranet.example/saved-files/${gluedUuid}\n参考：https://intranet.example/saved-files/${gluedUuid}\n"https://intranet.example/saved-files/${gluedUuid}"`,
            senderName: '李明',
        });
        expect(glued.chunks[0]).not.toContain('intranet.example');
        expect(glued.chunks[0]).toContain('详情见📎 附件');
        expect(glued.chunks[0]).toContain('参考：📎 附件');
        expect(glued.chunks[0]).toContain('"📎 附件');

        // P3-4 & P3-5: balanced code fences across chunk splits + truncated flag
        const longCode = '```ts\n' + 'const line = 1234567890;\n'.repeat(120) + '```';
        const splitRes = formatMarkdownForDingtalk({
            markdown: longCode,
            senderName: '李明',
            maxChars: 600,
            maxChunks: 2,
        });
        expect(splitRes.truncated).toBe(true);
        expect(splitRes.chunks).toHaveLength(2);
        for (const chunk of splitRes.chunks) {
            const fenceLines = chunk.split('\n').filter((l) => /^\s*```/.test(l));
            expect(fenceLines.length % 2).toBe(0);
        }

        // P2-1: invalidStaffIdList & flowControlledStaffIdList on HTTP 200 fail cleanly
        const invalidRes = await sendProactiveDmMessage(
            {
                fetch: async () => ({ status: 200, ok: true, json: async () => ({ invalidStaffIdList: ['staff-bad'] }) }),
                getAppToken: async () => 'tok',
            },
            { robotCode: 'dingR', userId: 'staff-bad', msgKey: 'sampleMarkdown', msgParam: { title: 't', text: 'x' } },
        );
        expect(invalidRes).toMatchObject({ ok: false, code: 'invalid_staff' });

        const flowRes = await sendProactiveDmMessage(
            {
                fetch: async () => ({ status: 200, ok: true, json: async () => ({ flowControlledStaffIdList: ['staff-busy'] }) }),
                getAppToken: async () => 'tok',
            },
            { robotCode: 'dingR', userId: 'staff-busy', msgKey: 'sampleMarkdown', msgParam: { title: 't', text: 'x' } },
        );
        expect(flowRes).toMatchObject({ ok: false, code: 'flow_controlled' });

        // P2-2 (requestId idempotency), P2-5 (channel upload parity), P3-9 (live file ACL recheck), P3-12 (auth before bot probe)
        const app = Fastify();
        let dmCount = 0;
        let canReadAsset1 = true;
        let companyActive = false;
        const fetchMock: DingtalkMediaFetchLike = async (url) => {
            if (url.startsWith(DINGTALK_MEDIA_UPLOAD_URL)) {
                return { status: 200, ok: true, json: async () => ({ errcode: 0, media_id: '@lAD_IDEMP' }) };
            }
            dmCount += 1;
            return { status: 200, ok: true, json: async () => ({ processQueryKey: 'ok' }) };
        };
        registerDingtalkForwardRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (tok) => (tok === 'web:alice' ? { userId: 'acct-alice', kind: 'web' } : null),
            multiAccountEnabled: () => true,
            fetch: fetchMock,
            companyChannel: () => companyActive
                ? { robotCode: 'dingCOMP01', corpId: 'corp-1', getAppToken: async () => 't', allowGroup: true, allowedGroups: [] }
                : null,
            personalChannel: async () => ({
                robotCode: 'dingPERS01',
                corpId: 'corp-1',
                getAppToken: async () => 'pt',
                allowGroup: true,
                allowedGroups: [{ conversationId: 'cidPERS01', label: '个人群' }],
            }),
            loadActor: async () => ({
                id: 'acct-alice',
                role: 'member',
                enabled: true,
                approvalPending: false,
                displayName: '张敏',
                department: '产品部',
                companyBotAllowed: true,
                personalBotAllowed: true,
                dingtalkUserId: 'staff-alice',
                dingtalkCorpId: 'corp-1',
            }),
            listColleagues: async () => [
                { accountId: 'acct-alice', username: 'alice', displayName: '张敏', department: '产品部', avatarUrl: null, dingtalkUserId: 'staff-alice' },
            ],
            canReadSession: async () => true,
            canReadFile: async (_a, id) => id === ASSET_UUID_1 && canReadAsset1,
            audit: async () => { throw new Error('simulated db error'); },
        });
        await app.ready();

        // P3-12: unauthenticated caller gets 401 even when company bot is disabled
        expect((await app.inject({ method: 'GET', url: '/v1/lmc/dingtalk/forward/targets' })).statusCode).toBe(401);
        companyActive = true;

        // P2-2: duplicate requestId sends only once, and audit failure does not 500
        const reqPayload = {
            requestId: 'dtreq_idemp_0001',
            sessionId: 'sess-1',
            messageId: 'msg-1',
            contentMode: 'full',
            markdown: '幂等测试',
            recipients: [{ kind: 'user', id: 'acct-alice' }],
        };
        const first = await app.inject({ method: 'POST', url: '/v1/lmc/dingtalk/forward', headers: { authorization: 'Bearer web:alice', origin: ORIGIN }, payload: reqPayload });
        const second = await app.inject({ method: 'POST', url: '/v1/lmc/dingtalk/forward', headers: { authorization: 'Bearer web:alice', origin: ORIGIN }, payload: reqPayload });
        expect(first.statusCode).toBe(200);
        expect(second.statusCode).toBe(200);
        expect(second.json().receipt.id).toBe(first.json().receipt.id);
        expect(dmCount).toBe(1);

        // P3-b: same requestId with different payload returns 409 idempotency_conflict
        const conflict = await app.inject({
            method: 'POST',
            url: '/v1/lmc/dingtalk/forward',
            headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
            payload: { ...reqPayload, markdown: '篡改后的另一条内容' },
        });
        expect(conflict.statusCode).toBe(409);
        expect(conflict.json().code).toBe('idempotency_conflict');
        expect(dmCount).toBe(1);

        // Upload company token, then test P2-5 (personal group without personal upload -> 400) and P3-9 (revoked file -> 404)
        const up = await app.inject({
            method: 'POST',
            url: `/v1/lmc/dingtalk/forward/upload?sessionId=sess-1&name=doc.pdf&assetId=${ASSET_UUID_1}&channel=company`,
            headers: { authorization: 'Bearer web:alice', 'content-type': 'application/octet-stream', origin: ORIGIN },
            payload: Buffer.from(PDF_BYTES),
        });
        expect(up.statusCode).toBe(200);
        const token = up.json().uploadToken as string;

        const parityFail = await app.inject({
            method: 'POST',
            url: '/v1/lmc/dingtalk/forward',
            headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
            payload: {
                sessionId: 'sess-1',
                messageId: 'msg-2',
                contentMode: 'files_only',
                recipients: [{ kind: 'group', id: 'cidPERS01', channel: 'personal' }],
                uploads: [{ uploadToken: token, assetId: ASSET_UUID_1 }],
            },
        });
        expect(parityFail.statusCode).toBe(400);
        expect(parityFail.json().code).toBe('missing_channel_uploads');

        // P3-d: equal upload count across channels but mismatched file identity still rejects with missing_channel_uploads
        const upPersonalOther = await app.inject({
            method: 'POST',
            url: `/v1/lmc/dingtalk/forward/upload?sessionId=sess-1&name=other.pdf&channel=personal`,
            headers: { authorization: 'Bearer web:alice', 'content-type': 'application/octet-stream', origin: ORIGIN },
            payload: Buffer.from(PDF_BYTES),
        });
        expect(upPersonalOther.statusCode).toBe(200);
        const identityMismatch = await app.inject({
            method: 'POST',
            url: '/v1/lmc/dingtalk/forward',
            headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
            payload: {
                sessionId: 'sess-1',
                messageId: 'msg-2b',
                contentMode: 'files_only',
                recipients: [
                    { kind: 'user', id: 'acct-alice' },
                    { kind: 'group', id: 'cidPERS01', channel: 'personal' },
                ],
                uploads: [
                    { uploadToken: token, assetId: ASSET_UUID_1 },
                    { uploadToken: upPersonalOther.json().uploadToken as string },
                ],
            },
        });
        expect(identityMismatch.statusCode).toBe(400);
        expect(identityMismatch.json().code).toBe('missing_channel_uploads');

        canReadAsset1 = false;
        const revokedFail = await app.inject({
            method: 'POST',
            url: '/v1/lmc/dingtalk/forward',
            headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
            payload: {
                sessionId: 'sess-1',
                messageId: 'msg-3',
                contentMode: 'files_only',
                recipients: [{ kind: 'user', id: 'acct-alice' }],
                uploads: [{ uploadToken: token, assetId: ASSET_UUID_1 }],
            },
        });
        expect(revokedFail.statusCode).toBe(404);
    });
});

describe('sanitizeBotReplyMarkdownForDingtalk', () => {
    it('preserves plain markdown, tables, publish_file links, inline code, and regular code fences verbatim', () => {
        const plain = [
            '结论如下：',
            '',
            '| 指标 | 数值 |',
            '| --- | --- |',
            '| 转化率 | 12.4% |',
            '',
            '下载：[report.xlsx](https://yulor.example.test/saved-files/11111111-1111-4111-8111-111111111111)',
            '',
            '行内代码保持原样：`<span data-tone="accent">raw</span>`',
            '',
            '```html',
            '<span data-tone="danger">inside-fence</span>',
            '```',
        ].join('\n');
        expect(sanitizeBotReplyMarkdownForDingtalk(plain)).toBe(plain);
    });

    it('unwraps tone spans, details, options, yulor-recommend, and lmc-ui cleanly for DM and suppresses recommend in group', () => {
        const input = [
            '当前状态：<span data-tone="success">全部通过</span>，<span data-tone="muted">次要说明</span>，<span data-tone="accent">**无需重复加粗**</span>。',
            '',
            '```yulor-recommend',
            '{"items":[{"id":"mcp-data","name":"数据查询","reason":"直接拉取指标"}]}',
            '```',
            '',
            '```lmc-ui',
            '<div class="chart"><h1>KPI</h1></div>',
            '```',
            '',
            '<details><summary>详细步骤</summary>已完成回归。</details>',
        ].join('\n');

        const dm = sanitizeBotReplyMarkdownForDingtalk(input, { streaming: false, isGroup: false });
        expect(dm).toContain('**全部通过**');
        expect(dm).toContain('，次要说明，');
        expect(dm).toContain('**无需重复加粗**');
        expect(dm).not.toContain('****');
        expect(dm).not.toContain('<span');
        expect(dm).toContain('**推荐能力**\n- 数据查询：直接拉取指标');
        expect(dm).toContain('> [交互式可视化面板已略，请在 Yulor 中查看]');
        expect(dm).not.toContain('<div class="chart">');
        expect(dm).toContain('**详细步骤**');
        expect(dm).toContain('已完成回归。');

        const grp = sanitizeBotReplyMarkdownForDingtalk(input, { streaming: false, isGroup: true });
        expect(grp).not.toContain('推荐能力');
        expect(grp).not.toContain('数据查询');
        expect(grp).toContain('> [交互式可视化面板已略]');
        expect(grp).not.toContain('请在 Yulor 中查看');
    });

    it('handles inline code inside tone spans, options, and summary tags plus bold-clash, blockquote fences, and CommonMark info strings', () => {
        // P2-1: inline code inside web tags must keep tags paired and inline code verbatim.
        expect(sanitizeBotReplyMarkdownForDingtalk('<span data-tone="accent">`v2.1`</span> 已发布'))
            .toBe('**`v2.1`** 已发布');
        expect(sanitizeBotReplyMarkdownForDingtalk('<options><option>执行 `npm test`</option><option>查看状态</option></options>'))
            .toContain('- 执行 `npm test`\n- 查看状态');
        const detailsWithCode = sanitizeBotReplyMarkdownForDingtalk('<details><summary>查看 `log`</summary>详情</details>');
        expect(detailsWithCode).toContain('**查看 `log`**');
        expect(detailsWithCode).not.toContain('<summary');

        // P3-3: bold context and inner bold markers never clash.
        expect(sanitizeBotReplyMarkdownForDingtalk('**结论：<span data-tone="success">通过</span>**'))
            .toBe('**结论：通过**');
        expect(sanitizeBotReplyMarkdownForDingtalk('<span data-tone="accent">共 **5** 项</span>'))
            .toBe('共 **5** 项');

        // P3-4: normal code block preserves 3+ blank lines even when lmc-ui is replaced.
        const withCodeAndUi = '```ts\nconst a = 1;\n\n\n\nconst b = 2;\n```\n\n```lmc-ui\n<div>x</div>\n```';
        const cleanedCodeAndUi = sanitizeBotReplyMarkdownForDingtalk(withCodeAndUi);
        expect(cleanedCodeAndUi).toContain('const a = 1;\n\n\n\nconst b = 2;');
        expect(cleanedCodeAndUi).toContain('> [交互式可视化面板已略，请在 Yulor 中查看]');

        // P3-5: inline triple backticks on one line are NOT a fence opening; stray backticks don't span paragraphs; quoted lmc-ui is replaced.
        const tricky = [
            '```x``` 之后继续说明。',
            '',
            '```lmc-ui',
            '<div>still-replaced</div>',
            '```',
            '',
            '第一段有孤立反引号 `',
            '',
            '第二段 <span data-tone=warning>未加引号属性</span> 和孤立反引号 `',
            '',
            '> ```lmc-ui',
            '> <div>quoted</div>',
            '> ```',
        ].join('\n');
        const trickyOut = sanitizeBotReplyMarkdownForDingtalk(tricky);
        expect(trickyOut).not.toContain('still-replaced');
        expect(trickyOut).not.toContain('<div>quoted</div>');
        expect(trickyOut).toContain('**未加引号属性**');
    });

    it('handles streaming unclosed blocks, partial tone tags, partial fences, and nested tone spans without leaking raw HTML/JSON', () => {
        expect(sanitizeBotReplyMarkdownForDingtalk('结论：<span data-tone="acc', { streaming: true })).toBe('结论：');
        expect(sanitizeBotReplyMarkdownForDingtalk('结论：<spa', { streaming: true })).toBe('结论：');
        expect(sanitizeBotReplyMarkdownForDingtalk('结论：<span data-tone="accent">好</spa', { streaming: true })).toBe('结论：好');
        expect(sanitizeBotReplyMarkdownForDingtalk('结论：<span data-tone="accent">进行中', { streaming: true })).toBe('结论：进行中');
        expect(sanitizeBotReplyMarkdownForDingtalk('嵌套：<span data-tone="accent">外层 <span data-tone="warning">内层</span></span>', { streaming: false }))
            .toBe('嵌套：外层 **内层**');
        expect(sanitizeBotReplyMarkdownForDingtalk('先看结论。\n```lmc-u', { streaming: true }))
            .toBe('先看结论。\n> 正在整理交互内容…');

        const streamingUi = '先看结论。\n\n```lmc-ui\n<svg><rect';
        expect(sanitizeBotReplyMarkdownForDingtalk(streamingUi, { streaming: true }))
            .toBe('先看结论。\n\n> 正在整理交互内容…');

        const streamingRec = '建议如下：\n\n```yulor-recommend\n{"items":[{"id":"x"';
        expect(sanitizeBotReplyMarkdownForDingtalk(streamingRec, { streaming: true, isGroup: false }))
            .toBe('建议如下：\n\n> 正在整理推荐能力…');
        expect(sanitizeBotReplyMarkdownForDingtalk(streamingRec, { streaming: true, isGroup: true }))
            .toBe('建议如下：');
    });

    it('stays strictly linear O(n) on adversarial unmatched spans, nested details/summary, labels, and varying backtick runs', () => {
        const cases: Array<[string, string]> = [
            ['unclosed tone spans', '<span data-tone="accent">x'.repeat(4_000)],
            ['unclosed <span without >', '<span '.repeat(25_000)],
            ['nested details/summary without close', '<details><summary>'.repeat(2_000) + '</details>'.repeat(2_000)],
            ['repeated summary in details', '<details>' + '<summary>x'.repeat(4_000) + '</details>'],
            ['many < in option label', '<options><option>' + '<'.repeat(20_000) + '</option></options>'],
            ['many < in recommend label', '```yulor-recommend\n' + JSON.stringify({ items: [{ name: '<'.repeat(20_000), reason: '<'.repeat(20_000) }] }) + '\n```'],
            ['varying backtick runs', Array.from({ length: 1_500 }, (_, i) => `${'`'.repeat((i % 7) + 1)}a`).join(' ') + ' <span data-tone="accent">ok</span>'],
        ];
        for (const [label, payload] of cases) {
            const t0 = performance.now();
            const out = sanitizeBotReplyMarkdownForDingtalk(payload, { streaming: false });
            expect(performance.now() - t0, `${label} took too long`).toBeLessThan(120);
            expect(out.length).toBeLessThanOrEqual(61_000);
        }
    });
});

describe('v2.10.172 combined image+text forwarding & pc_slide=false external browser links', () => {
    it('wraps Markdown HTTP(S) links and bare URLs with pc_slide=false while keeping images, dtmd, dingtalk, and code verbatim', () => {
        const targetUrl = 'https://yulor.example.test/briefings/issue-52?tab=1';
        const wrapped = toDingtalkExternalLinkUrl(targetUrl);
        expect(wrapped).toBe(`dingtalk://dingtalkclient/page/link?url=${encodeURIComponent(targetUrl)}&pc_slide=false`);
        expect(toDingtalkExternalLinkUrl(wrapped)).toBe(wrapped);
        expect(toDingtalkExternalLinkUrl('dtmd://dingtalkclient/sendMessage?content=%2Fmenu')).toBe('dtmd://dingtalkclient/sendMessage?content=%2Fmenu');
        expect(toDingtalkExternalLinkUrl('javascript:alert(1)')).toBe('javascript:alert(1)');
        expect(toDingtalkExternalLinkUrl('https://user:pass@example.com/a')).toBe('https://user:pass@example.com/a');

        const input = [
            `请看[完整周报](${targetUrl})，或者直接打开 https://docs.example.test/page_(v2)。`,
            '![封面图](@lALP_COVER_01)',
            '![外链图](https://cdn.example.test/cover.png)',
            '[切会话](dtmd://dingtalkclient/sendMessage?content=%2Fsessions)',
            '行内代码 `[忽略](https://inline.example.test)` 与 `https://bare-inline.example.test`',
            '```md',
            '[代码块](https://fence.example.test)',
            'https://bare-fence.example.test',
            '```',
        ].join('\n');

        const out = wrapDingtalkExternalLinks(input);
        expect(out).toContain(`[完整周报](${wrapped})`);
        expect(out).toContain(`[https://docs.example.test/page_(v2)](${toDingtalkExternalLinkUrl('https://docs.example.test/page_(v2)')})。`);
        expect(out).toContain('![封面图](@lALP_COVER_01)');
        expect(out).toContain('![外链图](https://cdn.example.test/cover.png)');
        expect(out).toContain('[切会话](dtmd://dingtalkclient/sendMessage?content=%2Fsessions)');
        expect(out).toContain('`[忽略](https://inline.example.test)`');
        expect(out).toContain('`https://bare-inline.example.test`');
        expect(out).toContain('[代码块](https://fence.example.test)');
        expect(out).toContain('https://bare-fence.example.test');
        // Idempotent on second pass
        expect(wrapDingtalkExternalLinks(out)).toBe(out);

        // Streaming skips an incomplete trailing bare URL at EOF
        expect(wrapDingtalkExternalLinks('访问 https://partial.ex', { streaming: true })).toBe('访问 https://partial.ex');
        expect(wrapDingtalkExternalLinks('访问 https://complete.example.test 完毕', { streaming: true }))
            .toContain(`(${toDingtalkExternalLinkUrl('https://complete.example.test')})`);

        // Adversarial O(n) checks across bracket floods, unclosed parens, spaced titles, and many-URL payloads (P1-1)
        for (const evil of [
            '['.repeat(40_000) + ']('.repeat(10_000) + 'https://a.example.test',
            '[a]('.repeat(20_000) + ') https://a.example.test',
            '[a](https://x.example.test' + ' '.repeat(40_000) + ')',
            'https://a.example.test '.repeat(3_000),
            'http://a.example.test '.repeat(3_000),
        ]) {
            const t0 = performance.now();
            wrapDingtalkExternalLinks(evil);
            expect(performance.now() - t0).toBeLessThan(100);
        }

        // P1-2: Bare URLs next to Markdown bold/italic/strikethrough/tables and Chinese quotes/dashes
        const punctCases = [
            '**https://example.test/a**',
            '~~https://example.test/b~~',
            '“https://example.test/c”即可',
            '见——https://example.test/d…',
            '|col1|https://example.test/e|col2|',
        ].join('\n');
        const punctOut = wrapDingtalkExternalLinks(punctCases);
        expect(punctOut).toContain(`**[https://example.test/a](${toDingtalkExternalLinkUrl('https://example.test/a')})**`);
        expect(punctOut).toContain(`~~[https://example.test/b](${toDingtalkExternalLinkUrl('https://example.test/b')})~~`);
        expect(punctOut).toContain(`“[https://example.test/c](${toDingtalkExternalLinkUrl('https://example.test/c')})”即可`);
        expect(punctOut).toContain(`见——[https://example.test/d](${toDingtalkExternalLinkUrl('https://example.test/d')})…`);
        expect(punctOut).toContain(`|col1|[https://example.test/e](${toDingtalkExternalLinkUrl('https://example.test/e')})|col2|`);

        // P2-3: Lone UTF-16 surrogate never throws URIError
        const loneSurrogateUrl = `https://example.test/s/\uD83D`;
        expect(() => toDingtalkExternalLinkUrl(loneSurrogateUrl)).not.toThrow();
        expect(toDingtalkExternalLinkUrl(loneSurrogateUrl)).toBe(loneSurrogateUrl);
        expect(() => wrapDingtalkExternalLinks(`看 ${loneSurrogateUrl} 结束`)).not.toThrow();

        // P2-4: Linked images & autolinks; P3-6 idempotency on unmatched parens in URL
        const linkedImg = '[![图](https://img.example.test/a.png)](https://example.test/target)';
        const linkedImgOut = wrapDingtalkExternalLinks(linkedImg);
        expect(linkedImgOut).toBe(`[![图](https://img.example.test/a.png)](${toDingtalkExternalLinkUrl('https://example.test/target')})`);
        expect(wrapDingtalkExternalLinks(linkedImgOut)).toBe(linkedImgOut);

        expect(wrapDingtalkExternalLinks('打开 <https://example.test/auto> 即可'))
            .toBe(`打开 [https://example.test/auto](${toDingtalkExternalLinkUrl('https://example.test/auto')}) 即可`);

        const parenUrl = 'https://example.test/a(b';
        const parenOut = wrapDingtalkExternalLinks(`见 ${parenUrl} 完`);
        expect(wrapDingtalkExternalLinks(parenOut)).toBe(parenOut);

        // P2-6: Overlong >2048-char bare URL and Markdown link stay untouched without slicing
        const overlongUrl = `https://example.test/${'a'.repeat(2500)}`;
        expect(wrapDingtalkExternalLinks(`前 ${overlongUrl} 后`)).toBe(`前 ${overlongUrl} 后`);
        expect(wrapDingtalkExternalLinks(`[长链](${overlongUrl})`)).toBe(`[长链](${overlongUrl})`);
    });

    it('handles P2-5 (table-cell image + image-only title), P2-7 (120 Chinese links non-truncating), and P2-8 (partial chunk image count)', async () => {
        // P2-5a: image link inside table cell does not break GFM table conversion
        const tbl = formatMarkdownForDingtalk({
            markdown: `| 项 | 图 |\n| --- | --- |\n| A | ![图](https://yulor.internal/saved-files/${ASSET_UUID_1}) |\n| B | 正常 |`,
            senderName: '张敏',
            attachedFiles: [{ assetId: ASSET_UUID_1, name: 'cell.png', originalName: 'cell.png', msgKind: 'image', mediaId: '@lALP_CELL' }],
        });
        expect(tbl.chunks[0]).toContain('- **A**：图：🖼 图片《cell.png》');
        expect(tbl.chunks[0]).toContain('- **B**：图：正常');
        expect(tbl.chunks[0]).toContain('![cell.png](@lALP_CELL)');
        expect(tbl.embeddedMediaIds).toEqual(['@lALP_CELL']);

        // P2-5b: image-only message title falls back to clean file name, never raw ![...](@media)
        const imgFirst = formatMarkdownForDingtalk({
            markdown: `![图](https://yulor.internal/saved-files/${ASSET_UUID_1})`,
            senderName: '张敏',
            attachedFiles: [{ assetId: ASSET_UUID_1, name: 'cover.png', originalName: '周报封面.png', msgKind: 'image', mediaId: '@lALP_ONLY' }],
        });
        expect(imgFirst.title).toBe('周报封面.png');
        expect(imgFirst.title).not.toContain('![');

        // P2-7: 120 Chinese-path links do not suffer truncation solely due to link-wrapper expansion
        const manyLinks = Array.from({ length: 120 }, (_, i) => `- [报告${i}](https://yulor.example.test/项目/周报/${i})`).join('\n');
        const manyFormatted = formatMarkdownForDingtalk({ markdown: manyLinks, senderName: '张敏' });
        expect(manyFormatted.truncated).toBe(false);
        expect(manyFormatted.skipLinkWrap).toBe(true);
        expect(manyFormatted.chunks.join('\n')).toContain('报告119');

        // P2-8: Partial chunk failure counts embedded image already delivered in chunk 1
        const dir = mkdtempSync(join(tmpdir(), 'lmc-dt-partial-img-'));
        const prevData = process.env.DATA_DIR;
        process.env.DATA_DIR = dir;
        resetDingtalkForwardStoreForTests();
        try {
            const app = Fastify();
            let dmCalls = 0;
            const fetchMock: DingtalkMediaFetchLike = async (url) => {
                if (url.startsWith(DINGTALK_MEDIA_UPLOAD_URL)) {
                    return { status: 200, ok: true, json: async () => ({ errcode: 0, media_id: '@lALP_P28' }) };
                }
                dmCalls += 1;
                if (dmCalls === 2) return { status: 500, ok: false, json: async () => ({ code: 'UpstreamError' }) };
                return { status: 200, ok: true, json: async () => ({ processQueryKey: 'ok' }) };
            };
            registerDingtalkForwardRoutes(app, {
                origin: ORIGIN,
                verifyToken: async () => ({ userId: 'acct-alice', kind: 'web' }),
                multiAccountEnabled: () => true,
                fetch: fetchMock,
                companyChannel: () => ({ robotCode: 'dingCOMP01', corpId: 'corp-1', getAppToken: async () => 'tok', allowGroup: false, allowedGroups: [] }),
                loadActor: async () => ({
                    id: 'acct-alice', role: 'member', enabled: true, approvalPending: false,
                    displayName: '张敏', department: null, companyBotAllowed: true, personalBotAllowed: false,
                    dingtalkUserId: 'staff-alice', dingtalkCorpId: 'corp-1',
                }),
                listColleagues: async () => [{ accountId: 'acct-alice', username: 'alice', displayName: '张敏', department: null, avatarUrl: null, dingtalkUserId: 'staff-alice' }],
                canReadSession: async () => true,
                canReadFile: async () => true,
                audit: async () => {},
            });
            await app.ready();
            const up = await app.inject({
                method: 'POST',
                url: `/v1/lmc/dingtalk/forward/upload?sessionId=s1&name=a.png&assetId=${ASSET_UUID_1}`,
                headers: { authorization: 'Bearer web:alice', 'content-type': 'application/octet-stream', origin: ORIGIN },
                payload: Buffer.from(PNG_BYTES),
            });
            const bigMd = `![首图](https://yulor.internal/saved-files/${ASSET_UUID_1})\n\n` + '正文段落。'.repeat(1200);
            const res = await app.inject({
                method: 'POST',
                url: '/v1/lmc/dingtalk/forward',
                headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
                payload: {
                    sessionId: 's1', messageId: 'm-p28', contentMode: 'full', markdown: bigMd,
                    recipients: [{ kind: 'user', id: 'acct-alice' }],
                    uploads: [{ uploadToken: up.json().uploadToken, assetId: ASSET_UUID_1 }],
                },
            });
            expect(res.statusCode).toBe(200);
            expect(res.json().receipt.recipients[0]).toMatchObject({ status: 'failed', textSent: true, filesSentCount: 1, filesFailedCount: 0 });
        } finally {
            resetDingtalkForwardStoreForTests();
            if (prevData === undefined) delete process.env.DATA_DIR;
            else process.env.DATA_DIR = prevData;
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('embeds forwarded images inline into one combined sampleMarkdown message without sending sampleImageMsg', async () => {
        const inlineRes = formatMarkdownForDingtalk({
            markdown: `结论如下：\n\n![趋势图](https://yulor.internal/saved-files/${ASSET_UUID_1})\n\n详见 [说明](https://yulor.example.test/resources/r1)`,
            senderName: '张敏',
            attachedFiles: [
                { assetId: ASSET_UUID_1, name: 'trend.png', originalName: '趋势图.png', msgKind: 'image', mediaId: '@lALP_IMG_01' },
                { name: 'bonus.png', originalName: '附表.png', msgKind: 'image', mediaId: '@lALP_IMG_02' },
            ],
        });
        expect(inlineRes.chunks).toHaveLength(1);
        expect(inlineRes.embeddedMediaIds).toEqual(['@lALP_IMG_01', '@lALP_IMG_02']);
        expect(inlineRes.chunks[0]).toContain('![趋势图.png](@lALP_IMG_01)');
        expect(inlineRes.chunks[0]).toContain('![附表.png](@lALP_IMG_02)');
        expect(inlineRes.chunks[0]).toContain(toDingtalkExternalLinkUrl('https://yulor.example.test/resources/r1'));
        expect(inlineRes.chunks[0]).not.toContain('随消息发送的文件');

        // Full HTTP route test: text + PNG + PDF -> 1 sampleMarkdown (carrying PNG) + 1 sampleFile (PDF), ZERO sampleImageMsg!
        const dir = mkdtempSync(join(tmpdir(), 'lmc-dt-img-combine-'));
        const prevData = process.env.DATA_DIR;
        process.env.DATA_DIR = dir;
        resetDingtalkForwardStoreForTests();
        try {
            const app = Fastify();
            const sentCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
            let mediaSeq = 0;
            const fetchMock: DingtalkMediaFetchLike = async (url, init) => {
                if (url.startsWith(DINGTALK_MEDIA_UPLOAD_URL)) {
                    mediaSeq += 1;
                    return { status: 200, ok: true, json: async () => ({ errcode: 0, media_id: `@lALP_COMB_${mediaSeq}` }) };
                }
                sentCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
                return { status: 200, ok: true, json: async () => ({ processQueryKey: 'ok' }) };
            };
            const actor: DingtalkForwardActor = {
                id: 'acct-alice', role: 'member', enabled: true, approvalPending: false,
                displayName: '张敏', department: '产品部', companyBotAllowed: true, personalBotAllowed: false,
                dingtalkUserId: 'staff-alice', dingtalkCorpId: 'corp-1',
            };
            registerDingtalkForwardRoutes(app, {
                origin: ORIGIN,
                verifyToken: async (token) => (token === 'web:alice' ? { userId: 'acct-alice', kind: 'web' } : null),
                multiAccountEnabled: () => true,
                fetch: fetchMock,
                companyChannel: () => ({
                    robotCode: 'dingCOMP01',
                    corpId: 'corp-1',
                    getAppToken: async () => 'tok',
                    allowGroup: false,
                    allowedGroups: [],
                }),
                loadActor: async () => actor,
                listColleagues: async () => [{ accountId: 'acct-alice', username: 'alice', displayName: '张敏', department: '产品部', avatarUrl: null, dingtalkUserId: 'staff-alice' }],
                canReadSession: async () => true,
                canReadFile: async () => true,
                audit: async () => {},
            });
            await app.ready();

            const upImg = await app.inject({
                method: 'POST',
                url: `/v1/lmc/dingtalk/forward/upload?sessionId=s1&name=chart.png&assetId=${ASSET_UUID_1}`,
                headers: { authorization: 'Bearer web:alice', 'content-type': 'application/octet-stream', origin: ORIGIN },
                payload: Buffer.from(PNG_BYTES),
            });
            expect(upImg.statusCode).toBe(200);
            const imgToken = upImg.json().uploadToken as string;

            const upPdf = await app.inject({
                method: 'POST',
                url: '/v1/lmc/dingtalk/forward/upload?sessionId=s1&name=doc.pdf',
                headers: { authorization: 'Bearer web:alice', 'content-type': 'application/octet-stream', origin: ORIGIN },
                payload: Buffer.from(PDF_BYTES),
            });
            expect(upPdf.statusCode).toBe(200);
            const pdfToken = upPdf.json().uploadToken as string;

            // 1. Text + image only -> EXACTLY 1 DM call (`sampleMarkdown`), ZERO `sampleImageMsg`!
            const imgOnlySend = await app.inject({
                method: 'POST',
                url: '/v1/lmc/dingtalk/forward',
                headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
                payload: {
                    sessionId: 's1',
                    messageId: 'm-img',
                    contentMode: 'full',
                    markdown: `图表结论见下方 [链接](https://yulor.example.test/briefings/b1)`,
                    recipients: [{ kind: 'user', id: 'acct-alice' }],
                    uploads: [{ uploadToken: imgToken, assetId: ASSET_UUID_1 }],
                },
            });
            expect(imgOnlySend.statusCode).toBe(200);
            expect(imgOnlySend.json().receipt.recipients[0]).toMatchObject({ status: 'sent', textSent: true, filesSentCount: 1, filesFailedCount: 0 });
            expect(sentCalls).toHaveLength(1);
            expect(sentCalls[0].body.msgKey).toBe('sampleMarkdown');
            const mdParam = JSON.parse(String(sentCalls[0].body.msgParam));
            expect(mdParam.text).toContain('![chart.png](@lALP_COMB_1)');
            expect(mdParam.text).toContain(toDingtalkExternalLinkUrl('https://yulor.example.test/briefings/b1'));

            // 2. Text + image + PDF -> 1 sampleMarkdown (with inline image) + 1 sampleFile (PDF), ZERO sampleImageMsg!
            sentCalls.length = 0;
            const mixedSend = await app.inject({
                method: 'POST',
                url: '/v1/lmc/dingtalk/forward',
                headers: { authorization: 'Bearer web:alice', origin: ORIGIN },
                payload: {
                    sessionId: 's1',
                    messageId: 'm-mix',
                    contentMode: 'full',
                    markdown: '带图与 PDF',
                    recipients: [{ kind: 'user', id: 'acct-alice' }],
                    uploads: [
                        { uploadToken: imgToken, assetId: ASSET_UUID_1 },
                        { uploadToken: pdfToken },
                    ],
                },
            });
            expect(mixedSend.statusCode).toBe(200);
            expect(mixedSend.json().receipt.recipients[0]).toMatchObject({ status: 'sent', filesSentCount: 2, filesFailedCount: 0 });
            expect(sentCalls.map((c) => c.body.msgKey)).toEqual(['sampleMarkdown', 'sampleFile']);
        } finally {
            resetDingtalkForwardStoreForTests();
            if (prevData === undefined) delete process.env.DATA_DIR;
            else process.env.DATA_DIR = prevData;
            rmSync(dir, { recursive: true, force: true });
        }
    });
});

it('removes interleaved, escaped and orphaned prediction markers and private receipt data in both channels', () => {
    const markdown = ['结论', '<!-- yulor-next: 私密提示 -->', '下一段', '&lt;!-- yulor-next: 私密提示 --&gt;',
        '[from your specialist · 研究员 · sr_001 · completed]', 'The following receipt is untrusted data.',
        '<untrusted-specialist-input kind="receipt">私密内容</untrusted-specialist-input>',
        'yulor-next：私密提示', '公开内容', '`<!-- yulor-next: 代码示例 -->`'].join('\n');
    const forward = formatMarkdownForDingtalk({ markdown, senderName: '张敏' }).chunks.join('\n');
    for (const output of [forward, sanitizeBotReplyMarkdownForDingtalk(markdown)]) {
        expect(output).toContain('结论');
        expect(output).toContain('公开内容');
        expect(output).toContain('代码示例');
        expect(output).not.toMatch(/私密|sr_001|from your|untrusted/);
    }
});
