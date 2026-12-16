import { describe, expect, it } from 'vitest';
import { parseTurnErrorNotice, turnErrorCopy, type TurnErrorKind } from './parseTurnErrorNotice';

describe('parseTurnErrorNotice', () => {
    it('drops the repeated engine prefix and keeps the raw notice for copying', () => {
        const text = '\nAntigravity: Antigravity did not complete the turn: Unknown model ID: example-model-medium\n';
        expect(parseTurnErrorNotice(text)).toEqual({
            engine: 'Antigravity',
            kind: 'model',
            detail: 'Unknown model ID: example-model-medium',
            raw: text.trim(),
        });
    });

    it.each<[TurnErrorKind, string]>([
        ['model', 'Antigravity: Antigravity model is not in this machine’s native catalog: example-model'],
        ['model', 'Antigravity: Antigravity does not advertise effort xhigh for example-model.'],
        ['model', 'Antigravity does not advertise effort variants for example-model.'],
        ['model', 'Codex: Unknown model ID: example-model'],
        ['quota', 'Antigravity: Antigravity quota or rate limit reached: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Contact your administrator to enable overages.'],
        ['quota', 'Antigravity: Antigravity did not complete the turn: 429 Too Many Requests'],
        ['quota', 'Codex error: usage limit reached, resets at 18:00'],
        ['quota', 'Claude: rate limit exceeded'],
        ['auth', 'Antigravity: Antigravity OAuth token expired mid-turn (UNAUTHENTICATED 401) and automatic refresh retry did not recover; check Google login in the native CLI or send "继续"'],
        ['auth', 'Antigravity: Antigravity Authentication required (transient OAuth token refresh failed after automatic ACP restart retry); check host network/proxy or Google login and retry'],
        ['auth', 'Codex: 401 Unauthorized'],
        ['auth', 'Codex error: unexpected status 401 Unauthorized'],
        ['timeout', 'Antigravity: Antigravity turn timed out: print timeout after 10m0s'],
        ['timeout', 'Antigravity did not complete the turn: stream idle timeout (5m0s)'],
        ['timeout', 'Antigravity could not load the model catalog during session startup (Unknown model ID: example-model-medium); host network or proxy timed out reaching Google Antigravity, please retry'],
        ['timeout', 'OpenClaw turn timed out'],
        ['generic', 'Antigravity: Antigravity did not complete the turn: INTERNAL: rst_stream'],
        ['generic', 'Antigravity: Antigravity conversation not found on this machine or belongs to another app (session missing). Start a new session.'],
        ['generic', 'Antigravity conversation not found on this machine or belongs to another app (session missing). Start a new session or verify your Antigravity account.'],
    ])('classifies as %s: %s', (kind, text) => {
        expect(parseTurnErrorNotice(text)?.kind).toBe(kind);
    });

    it('does not read the fixed fallback advice as a quota or login diagnosis', () => {
        const notice = parseTurnErrorNotice('Antigravity: Antigravity did not complete the turn; check Google login, model access and quota in the native CLI');
        expect(notice).toMatchObject({ kind: 'generic', detail: 'check Google login, model access and quota in the native CLI' });
    });

    it.each([
        '',
        'Done. All tests pass.',
        'Antigravity is an agentic CLI from Google.',
        'Antigravity: an agentic CLI with its own quota and rate limit rules.',
        'Antigravity did not complete the turn because the model ID was wrong.',
        'Antigravity did not complete the turn: I switched the model and it works now.',
        'Antigravity did not complete the turn: 这是因为模型 ID 不存在。',
        'Antigravity did not complete the turn; I restarted the process.',
        'Antigravity OAuth token expired, so sign in again.',
        'Antigravity Authentication required errors usually come from a proxy.',
        'Antigravity does not advertise effort levels for every model, which is why the picker is empty.',
        'Antigravity turn timed out twice today.',
        'Antigravity: Antigravity turn cancelled',
        'Codex: the rate limit handling lives in quota.ts.',
        'Codex: `401` means the login expired.',
        'Claude: 429 is the status code for rate limiting.',
        'Claude and Codex both timed out: see the log.',
        'Unknown model ID: example-model',
        'The log says "Antigravity: Antigravity did not complete the turn: Unknown model ID: x"',
        'Antigravity: Antigravity did not complete the turn: Unknown model ID: x\n\nThis means the catalog is stale.',
        `Antigravity: Antigravity did not complete the turn: ${'x'.repeat(900)}`,
    ])('leaves ordinary text alone: %s', (text) => {
        expect(parseTurnErrorNotice(text)).toBeNull();
    });

    it('tolerates missing text', () => {
        expect(parseTurnErrorNotice(undefined)).toBeNull();
        expect(parseTurnErrorNotice(null)).toBeNull();
    });
});

describe('turnErrorCopy', () => {
    const kinds: TurnErrorKind[] = ['model', 'quota', 'auth', 'timeout', 'generic'];

    it('has the agreed titles', () => {
        expect(kinds.map((kind) => turnErrorCopy(kind, true).title)).toEqual([
            '当前模型暂不可用', '模型额度或频率受限', '账号授权需要刷新', '本轮响应超时', '本轮执行未完成',
        ]);
        expect(kinds.map((kind) => turnErrorCopy(kind, false).title)).toEqual([
            'Model unavailable on this host', 'Quota or rate limit reached', 'Engine authorization expired', 'Turn timed out', 'Turn did not complete',
        ]);
    });

    it('keeps English free of CJK', () => {
        for (const kind of kinds) {
            const { summary, title, hint } = turnErrorCopy(kind, false);
            expect(summary.length).toBeGreaterThan(0);
            expect(summary + title + hint).not.toMatch(/[㐀-鿿]/);
        }
    });
});
