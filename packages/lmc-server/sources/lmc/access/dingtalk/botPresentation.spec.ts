import { expect, it } from 'vitest';
import { collectInlineImages, deliverNativeFile, mobileAnswer, reportLink } from './botPresentation';
import { DINGTALK_MEDIA_UPLOAD_URL } from './botReply';
import { detectBotMediaMime, safeGroupMedia } from './botMedia';
import type { FetchLike } from './client';

it('renders wide tables as stacked fields, removes web artifacts and separates specialist replies', () => {
    const output = mobileAnswer([
        '[from your specialist · 分析师 · sr_123 · completed]',
        '<span data-tone="accent">结论</span>[不支持的富文本内容]',
        '| 类别 | 一 | 二 | 三 | 四 |', '|---|---|---|---|---|', '| 结果 | 1 | 2 | 3 | 4 |',
        '[collabRoom · 复核] 同意', '<untrusted-specialist-input kind="room">hidden',
    ].join('\n'), { isGroup: true });
    expect(output).toContain('**分析师** · 已完成');
    expect(output).toContain('**复核** · 同意');
    expect(output).toContain('- **结果**\n  - 一：1');
    expect(output).toContain('四：4');
    expect(output).not.toMatch(/hidden|sr_123|span|富文本|\|/);
    expect(mobileAnswer('~~~html\n<b>sample</b>\n~~~')).toContain('<b>sample</b>');
});

it('summarizes collab_room outputs without rendering room IDs, orders or approval notes', () => {
    const result = { roomId: 'cr_0011223344556677', roomEpoch: 3, messages: [{ data: 'hidden order' }],
        outputs: [{ status: 'completed' }, { status: 'completed' }, { status: 'cancelled', data: 'private note' }] };
    expect(mobileAnswer(JSON.stringify({ result }), { isGroup: true })).toBe('**协同房间** · 第 3 轮\n- 已完成 2 项\n- 已取消 1 项');
});

it('restricts report actions to canonical same-origin HTTPS reports without query parameters', () => {
    const origin = 'https://example.test';
    expect(reportLink('[a](https://elsewhere.test/resources/x) [b](javascript:foo) [c](/session/s)', origin)).toBe('');
    expect(reportLink('[a](/resources/report-1?foo=1#tab)', origin)).toBe(origin + '/resources/report-1');
});

it('rejects invalid inline and oversized images, executable and binary text payloads', () => {
    expect(collectInlineImages('![chart](data:image/png;base64,QUJD)', [])).toBe('【图片无法展示】');
    const bytes = Buffer.alloc(24);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
    bytes.writeUInt32BE(10000, 16);
    bytes.writeUInt32BE(10000, 20);
    expect(safeGroupMedia({ name: 'x.png', mimeType: 'image/png', bytes })).toBe(false);
    expect(safeGroupMedia({ name: 'x.csv', mimeType: 'text/csv', bytes: Buffer.from([0, 1]) })).toBe(false);
    expect(safeGroupMedia({ name: 'x.pdf', mimeType: 'application/pdf', bytes: Buffer.from('MZ') })).toBe(false);
});

it.each(['xlsx', 'docx', 'csv', 'jpg', 'pdf', 'csv-rejected'])('uploads %s via multipart and sends a media ID', async kind => {
    const ext = kind.split('-')[0];
    const name = 'test.' + ext;
    const bytes = ext === 'jpg' ? Buffer.from([255, 216, 255, 192, 0, 11, 8, 0, 1, 0, 1, 1, 0, 0, 0])
        : ext === 'csv' ? Buffer.from('k,v\nx,2') : ext === 'pdf' ? Buffer.from('%PDF-1.4')
        : Buffer.from('PK\x03\x04[Content_Types].xml ' + (ext === 'docx' ? 'word/document.xml' : 'xl/workbook.xml'));
    let uploads = 0;
    const messages: string[] = [];
    const fetch: FetchLike = async (url, init) => {
        if (url.startsWith(DINGTALK_MEDIA_UPLOAD_URL)) {
            expect(init?.body).toBeInstanceOf(FormData);
            uploads++;
            const refused = kind === 'csv-rejected' && uploads === 1;
            return { status: 200, ok: true, json: async () => refused ? { errcode: 400 } : { errcode: 0, media_id: 'mock' } };
        }
        messages.push(JSON.parse(init!.body!).msgParam);
        return { status: 200, ok: true, json: async () => ({ errcode: 0 }) };
    };
    expect(await deliverNativeFile({ fetch, getAppToken: async () => 'dummy' },
        { isGroup: false, conversationId: 'chat', senderStaffId: 'staff', robotCode: 'robot' },
        { bytes, name, mimeType: detectBotMediaMime(bytes, name) })).toBe(true);
    expect(uploads).toBe(kind === 'csv-rejected' ? 2 : 1);
    expect(messages.map(m => JSON.parse(m))).toEqual([ext === 'jpg' ? { photoURL: 'mock' }
        : { mediaId: 'mock', fileName: kind === 'csv-rejected' ? 'test.zip' : name, fileType: kind === 'csv-rejected' ? 'zip' : ext }]);
});
