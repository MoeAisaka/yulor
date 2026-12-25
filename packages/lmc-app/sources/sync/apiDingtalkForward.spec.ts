import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./serverConfig', () => ({ getServerUrl: () => 'http://127.0.0.1:4193' }));
vi.mock('./apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => ({ token: 't'.repeat(43), secret: 's' }) } }));
vi.mock('./apiFileAssets', () => ({ fileAssetBlob: vi.fn(), getFileAsset: vi.fn() }));

import {
    __resetDingtalkForwardReceiptsForTest,
    collectMessageForwardFiles,
    detectClientSensitiveHints,
    splitForwardExcerpts,
    upsertSessionDingtalkReceipt,
    type DingtalkForwardReceipt,
} from './apiDingtalkForward';
import type { SavedFileMeta } from '@/utils/lmc/turnSavedFiles';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';

describe('apiDingtalkForward helpers', () => {
    afterEach(() => {
        __resetDingtalkForwardReceiptsForTest();
    });

    it('collects saved files from both TurnSavedFilesIndex and raw markdown links without duplicates', () => {
        const index = new Map<string, SavedFileMeta>([
            [UUID_1, { id: UUID_1, name: '汇总表.xlsx', size: 12345, messageId: 'm1' }],
        ]);
        const md = `参考 [汇总表](/saved-files/${UUID_1}) 和 [补充说明](https://yulor.example/saved-files/${UUID_2})`;
        const list = collectMessageForwardFiles(md, index, 'https://yulor.example');
        expect(list).toHaveLength(2);
        expect(list[0]).toEqual({ id: UUID_1, name: '汇总表.xlsx', size: 12345 });
        expect(list[1].id).toBe(UUID_2);
    });

    it('splits markdown into selectable paragraphs without breaking code blocks', () => {
        const md = [
            '### 结论',
            '',
            '第一段说明。',
            '',
            '```ts',
            'const a = 1;',
            '',
            'const b = 2;',
            '```',
            '',
            '最后一段建议。',
        ].join('\n');
        const parts = splitForwardExcerpts(md);
        expect(parts).toHaveLength(4);
        expect(parts[0].heading).toBe('结论');
        expect(parts[2].text).toContain('const b = 2;');
    });

    it('detects sensitive hints accurately', () => {
        expect(detectClientSensitiveHints('普通周报进展正常', ['周报.pdf'])).toEqual([]);
        expect(detectClientSensitiveHints('本文件为内部绝密，请联系 13800138000', ['薪资明细.xlsx']).length).toBeGreaterThanOrEqual(3);
    });

    it('upserts and deduplicates receipts by id in newest-first order', () => {
        const r1: DingtalkForwardReceipt = {
            id: 'dtf_1',
            accountId: 'a1',
            sessionId: 's1',
            messageId: 'm1',
            contentMode: 'full',
            note: null,
            title: 'T1',
            fileNames: [],
            sentAt: 1000,
            recipients: [],
        };
        const r2: DingtalkForwardReceipt = { ...r1, id: 'dtf_2', sentAt: 2000 };
        upsertSessionDingtalkReceipt(r1);
        upsertSessionDingtalkReceipt(r2);
        upsertSessionDingtalkReceipt({ ...r1, title: 'T1-updated' });
        expect(r2.sentAt).toBeGreaterThan(r1.sentAt);
    });
});
