import { describe, expect, it, vi } from 'vitest';

vi.mock('./serverConfig', () => ({ getServerUrl: () => 'https://example.invalid' }));
vi.mock('./sync', () => ({ sync: { getCredentials: () => null } }));

import { parseReviewQueueValue } from './reviewQueueKv';

describe('reviewQueueKv', () => {
    it('decodes base64 UTF-8 envelope and plain JSON review queue payloads cleanly', () => {
        const envelope = {
            version: 1,
            updatedAt: 1700000000000,
            items: [
                {
                    id: 'rq-1',
                    title: '检查版本发布',
                    summary: '所有单测通过，请确认是否上线。',
                    kind: 'approval',
                    priority: 'high',
                    status: 'open',
                    scope: 'default',
                    sessionId: 'sess-123',
                    createdAt: 1700000000000,
                    updatedAt: 1700000000000,
                },
            ],
        };
        const rawJson = JSON.stringify(envelope);
        const b64 = Buffer.from(rawJson, 'utf8').toString('base64');

        const fromB64 = parseReviewQueueValue(b64);
        expect(fromB64).toHaveLength(1);
        expect(fromB64[0].title).toBe('检查版本发布');
        expect(fromB64[0].priority).toBe('high');

        const fromJson = parseReviewQueueValue(rawJson);
        expect(fromJson).toHaveLength(1);
        expect(fromJson[0].id).toBe('rq-1');

        expect(parseReviewQueueValue('not-json')).toEqual([]);
        expect(parseReviewQueueValue(null)).toEqual([]);
    });
});
