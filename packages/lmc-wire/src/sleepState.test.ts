import { describe, expect, it } from 'vitest';
import { AgentSleepStateSchema, sanitizeSleepLabel } from './sleepState';

describe('AgentSleepStateSchema & sanitizeSleepLabel', () => {
    it('validates timer, wakeup, and cron payloads', () => {
        expect(AgentSleepStateSchema.parse({
            kind: 'timer',
            startedAt: 1_700_000_000_000,
            wakeAt: 1_700_000_300_000,
            label: '检查 GitHub Actions 构建进度',
            count: 1,
        })).toEqual({
            kind: 'timer',
            startedAt: 1_700_000_000_000,
            wakeAt: 1_700_000_300_000,
            label: '检查 GitHub Actions 构建进度',
            count: 1,
        });

        expect(AgentSleepStateSchema.parse({
            kind: 'cron',
            startedAt: 1_700_000_000_000,
            wakeAt: null,
            cronExpression: '*/5 * * * *',
            count: 2,
        })).toMatchObject({ kind: 'cron', cronExpression: '*/5 * * * *', count: 2 });

        expect(() => AgentSleepStateSchema.parse({
            kind: 'invalid',
            startedAt: 1_700_000_000_000,
        })).toThrow();
    });

    it('sanitizes multiline prompts, strips URLs/secrets without over-redacting normal words, and trims cleanly without splitting emoji', () => {
        expect(sanitizeSleepLabel('\n\n## Check build status\nSecond line')).toBe('Check build status');
        expect(sanitizeSleepLabel('检查 https://example.com/secret?token=abc 构建进度')).toBe('检查 构建进度');
        expect(sanitizeSleepLabel('https://e.com/a，检查构建')).toBe('，检查构建');
        expect(sanitizeSleepLabel('token=secret_1234567890 api_key:foo_bar 检查状态')).toBe('检查状态');
        expect(sanitizeSleepLabel('Authorization: Bearer super_secret_token_999 检查')).toBe('检查');
        expect(sanitizeSleepLabel('{"token": "xyz123456"} 密码：abc123456 token：tok999 检查')).toBe('{} 检查');
        expect(sanitizeSleepLabel('postgres://user:pass@db.internal:5432/app glpat-abcdefgh123 AIzaSyAbCdEfGhIjKlMn 检查')).toBe('检查');
        expect(sanitizeSleepLabel('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc s**k-proj1234567890 检查')).toBe('检查');
        // Must not over-redact ordinary English words starting with sk-
        expect(sanitizeSleepLabel('skipping flaky tests')).toBe('skipping flaky tests');
        expect(sanitizeSleepLabel('skill-review run')).toBe('skill-review run');
        expect(sanitizeSleepLabel('   ')).toBeUndefined();
        const emojiStr = '巡检🚀'.repeat(40);
        const trimmed = sanitizeSleepLabel(emojiStr)!;
        expect(trimmed.length).toBeLessThanOrEqual(80);
        expect(trimmed.endsWith('…')).toBe(true);
        // No lone surrogate
        expect(/[\uD800-\uDFFF]/.test(trimmed.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))).toBe(false);
    });
});
