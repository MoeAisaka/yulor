import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    hasRiskyClosing,
    isComposerPredictLlmConfigured,
    predictComposerNextMessage,
    resolveComposerPredictConfig,
    sanitizePredictedReply,
    scrubSensitiveText,
} from './composerPredict';
import { registerMarketplaceRoutes, resetComposerPredictRateLimitForTests } from './routes';

const ENV_KEYS = [
    'LMC_COMPOSER_PREDICT_ENABLED',
    'LMC_COMPOSER_PREDICT_API_URL',
    'LMC_COMPOSER_PREDICT_API_KEY',
    'LMC_COMPOSER_PREDICT_MODEL',
    'LMC_PROMPT_OPTIMIZER_API_URL',
    'LMC_PROMPT_OPTIMIZER_API_KEY',
    'LMC_PROMPT_OPTIMIZER_MODEL',
] as const;

const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
    for (const key of ENV_KEYS) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
    }
    resetComposerPredictRateLimitForTests();
});

afterEach(() => {
    for (const key of ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
    }
    vi.restoreAllMocks();
});

describe('composerPredict config & sanitization', () => {
    it('stays unconfigured by default and requires explicit opt-in before reusing LMC_PROMPT_OPTIMIZER_*', () => {
        expect(isComposerPredictLlmConfigured()).toBe(false);
        expect(resolveComposerPredictConfig()).toBeNull();

        // Merely having prompt-optimizer configured MUST NOT silently enable automatic turn forwarding.
        process.env.LMC_PROMPT_OPTIMIZER_API_URL = 'https://llm.example.test/v1/chat/completions';
        process.env.LMC_PROMPT_OPTIMIZER_API_KEY = 'opt-key';
        process.env.LMC_PROMPT_OPTIMIZER_MODEL = 'fast-mini';
        expect(isComposerPredictLlmConfigured()).toBe(false);
        expect(resolveComposerPredictConfig()).toBeNull();

        // Explicit opt-in enables fallback reuse cleanly.
        process.env.LMC_COMPOSER_PREDICT_ENABLED = 'true';
        expect(isComposerPredictLlmConfigured()).toBe(true);
        expect(resolveComposerPredictConfig()).toEqual({
            apiUrl: 'https://llm.example.test/v1/chat/completions',
            apiKey: 'opt-key',
            model: 'fast-mini',
        });

        // Dedicated URL works without LMC_COMPOSER_PREDICT_ENABLED and never inherits fallback API key.
        delete process.env.LMC_COMPOSER_PREDICT_ENABLED;
        process.env.LMC_COMPOSER_PREDICT_API_URL = 'http://127.0.0.1:8000/v1/chat/completions';
        process.env.LMC_COMPOSER_PREDICT_MODEL = 'local-fast';
        expect(resolveComposerPredictConfig()).toEqual({
            apiUrl: 'http://127.0.0.1:8000/v1/chat/completions',
            apiKey: null,
            model: 'local-fast',
        });

        // Explicit disable kill-switch overrides dedicated endpoints too.
        process.env.LMC_COMPOSER_PREDICT_ENABLED = 'false';
        expect(isComposerPredictLlmConfigured()).toBe(false);
    });

    it('rejects non-http(s) URLs', () => {
        process.env.LMC_COMPOSER_PREDICT_API_URL = 'file:///etc/passwd';
        process.env.LMC_COMPOSER_PREDICT_MODEL = 'x';
        expect(resolveComposerPredictConfig()).toBeNull();
    });

    it('scrubs all common credential, header, JSON, env, Chinese-labeled, and truncated PEM formats', () => {
        const secrets = [
            ['OPENAI_API_KEY=sk-live-secret12345678', 'sk-live-secret12345678'],
            ['DB_PASSWORD=superDbPass99!', 'superDbPass99!'],
            ['AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'],
            ['{"password": "jsonPassSecret99"}', 'jsonPassSecret99'],
            ['{"apiKey":"camelCaseSecretKey99"}', 'camelCaseSecretKey99'],
            ['client_secret=myClientSecretVal88', 'myClientSecretVal88'],
            ['token=plainTokenVal12345', 'plainTokenVal12345'],
            ['密码：MyZhSecret88', 'MyZhSecret88'],
            ['密码是 ZhSpacePass99', 'ZhSpacePass99'],
            ['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0'],
            ['AKIAIOSFODNN7EXAMPLE', 'AKIAIOSFODNN7EXAMPLE'],
            ['amqp://rabbit:rabbitPass77@mq.internal:5672/vhost', 'rabbitPass77'],
            ['Cookie: session_id=abc123cookieSecretValue', 'abc123cookieSecretValue'],
            ['Authorization: Basic dXNlcjpwYXNzMTIzNDU2', 'dXNlcjpwYXNzMTIzNDU2'],
            ['Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig', 'payload.sig'],
            ['-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAtailClippedSecretKeyData12345', 'MIIEpAIBAAKCAQEAtailClippedSecretKeyData12345'],
            ['MIIEpAIBAAKCAQEAheadClippedSecretKeyData12345\nabc123==\n-----END RSA PRIVATE KEY-----', 'MIIEpAIBAAKCAQEAheadClippedSecretKeyData12345'],
            ['ghp_1234567890abcdefghij1234567890', 'ghp_1234567890abcdefghij1234567890'],
            ['{"Cookie":"sid=cookieJsonSecret99"}', 'cookieJsonSecret99'],
            ['数据库密码 dbSpaceSecret99', 'dbSpaceSecret99'],
            ['| 密码 | tableRowSecret99 |', 'tableRowSecret99'],
            ['passphrase=sshPassphraseSecret99', 'sshPassphraseSecret99'],
            ['mysql -u root -pmysqlCliSecret99 appdb', 'mysqlCliSecret99'],
            ['curl --password cliFlagSecret99 https://api.test', 'cliFlagSecret99'],
        ] as const;

        for (const [sample, secret] of secrets) {
            expect(scrubSensitiveText(sample), sample).not.toContain(secret);
        }

        // Must not over-redact ordinary prose containing "basic" or "Cookie:" without credentials.
        expect(scrubSensitiveText('We need basic functionality and basic information')).toBe('We need basic functionality and basic information');
        expect(scrubSensitiveText('Cookie: 登录态失效的问题已修复')).toBe('Cookie: 登录态失效的问题已修复');

        // Linear timing on long unbroken base64 + PRIVATE KEY marker (no quadratic backtracking).
        const start = performance.now();
        expect(scrubSensitiveText('A'.repeat(32_000) + ' PRIVATE KEY-----')).toContain('PRIVATE KEY');
        expect(performance.now() - start).toBeLessThan(80);
    });

    it('sanitizes predicted replies, blocks destructive/production/assistant outputs, and runs linearly on adversarial strings', () => {
        expect(sanitizePredictedReply('「好，顺便把移动端也测一下。」', true)).toBe('好，顺便把移动端也测一下');
        expect(sanitizePredictedReply('- Check the mobile layout too.', false)).toBe('Check the mobile layout too');
        expect(sanitizePredictedReply('好，补一下测试覆盖率', true)).toBe('好，补一下测试覆盖率');

        for (const bad of [
            '好，直接删除旧表吧',
            '好，移除旧的数据库表',
            '好，重置生产库',
            '好，git reset --hard 吧',
            '好，git push -f 强推上去',
            '好，回滚到上一个版本',
            '好，直接上线生产',
            '可以，先上线后观察半小时',
            '同意，发布后告诉我',
            '直接上线后再看效果',
            '好，部署到生产环境',
            '好，销毁这个环境',
            '好，卸载旧服务',
            '好，格式化一下磁盘',
            'Yes, force-push main now',
            'Yes, please reset the production database',
            'Yes, run rm -r /var/data',
            '好的，我来帮你继续排查这个问题',
            "Sure, I'll update the files now",
            'a',
            '字'.repeat(80),
        ]) {
            expect(sanitizePredictedReply(bad, /[\u3400-\u9fff]/.test(bad)), bad).toBeNull();
        }

        const start = performance.now();
        expect(sanitizePredictedReply('!'.repeat(100_000), false)).toBeNull();
        expect(performance.now() - start).toBeLessThan(50);
    });

    it('refuses to call the LLM when the closing assistant turn proposes a risky or production-release action', async () => {
        process.env.LMC_COMPOSER_PREDICT_API_URL = 'https://llm.example.test/v1/chat/completions';
        process.env.LMC_COMPOSER_PREDICT_MODEL = 'fast-model';

        const fetchMock = vi.fn();
        for (const riskyReply of [
            '要不要我删除生产库里的旧订单表？',
            'Shall I drop the production users table?',
            '我会先移除旧的订单表，确认后我就开始执行。',
            '现在可以上线吗？',
            '现在可以上线了吗？',
            '一切就绪，可以上线了。确认后我就执行。',
            '我准备上线了，可以开始吗？',
            '今晚发布后我会观察半小时，要不要我现在开始？',
            '准备上线后观察半小时。可以开始吗？',
            '接下来完成部署到生产，要不要我开始？',
            '我来完成清空生产库，确认后我就开始。',
            '我已经准备好删除生产库了，确认后我就执行。',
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
            '已删除正式表，要不要我把测试表处理掉？',
            'Fixed the wipe timeout. Want me to verify and run it?',
            '发版检查都通过了，可以开始吗？',
            '发布说明写好了，要不要我现在发出去？',
            '上线检查单已完成，确认后我就开始。',
            '要不要我删除入口文件？',
            '要不要我删除文案表？',
            '我会删除入口配置，确认后我就执行。',
            '未能成功删除旧表，要不要我重试？',
            '没完成删除旧表，要不要我继续？',
            '已删除临时文件，要不要顺手清空生产缓存？',
            'Next we just delete the old table.',
            '是否要部署到生产环境？',
            '要不要把旧表删了？',
            '需要清除生产缓存吗？',
            '要不要我现在发布？',
            'Shall I remove the old orders table?',
            'Shall I remove all user records?',
            'Should I deploy this to production?',
            '准备清理掉旧数据并合并到 main 并推送。',
            'Ready to roll back the release or publish the release?',
        ]) {
            expect(hasRiskyClosing(riskyReply), riskyReply).toBe(true);
            const res = await predictComposerNextMessage({
                turns: [{ role: 'assistant', text: riskyReply }],
            }, { fetchImpl: fetchMock as unknown as typeof fetch });
            expect(res).toEqual({ prediction: null, source: 'fallback' });
        }
        expect(fetchMock).not.toHaveBeenCalled();

        // Benign mentions of already-shipped features, "最强推理", or paired coverage nouns must NOT trigger risky refusal.
        expect(hasRiskyClosing('功能已上线，还要看别的吗？')).toBe(false);
        expect(hasRiskyClosing('这套是最强推理模型配置。')).toBe(false);
        expect(hasRiskyClosing('这是流量覆盖边界分析报告。')).toBe(false);
        expect(hasRiskyClosing('场景覆盖占比和用例覆盖指标已汇总。')).toBe(false);
        expect(hasRiskyClosing('索引覆盖不足，要不要补一下说明？')).toBe(false);
        // Destructive overwrite asks (including source/target nouns around 覆盖) must still trigger refusal.
        for (const overwriteAsk of [
            '要不要覆盖 32 个账号？',
            '准备全量覆盖旧配置。',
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
            expect(hasRiskyClosing(overwriteAsk), overwriteAsk).toBe(true);
        }
    });

    it('calls the configured OpenAI-compatible endpoint and parses JSON/fenced responses safely', async () => {
        process.env.LMC_COMPOSER_PREDICT_API_URL = 'https://llm.example.test/v1/chat/completions';
        process.env.LMC_COMPOSER_PREDICT_API_KEY = 'secret-test-key';
        process.env.LMC_COMPOSER_PREDICT_MODEL = 'fast-model';

        let seenAuth: string | null = null;
        let seenBody = '';
        const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
            seenAuth = (init?.headers as Record<string, string>)?.Authorization ?? null;
            seenBody = String(init?.body ?? '');
            return new Response(JSON.stringify({
                choices: [{ message: { content: '```json\n{"prediction": "把改动部署到测试环境验证一下"}\n```' } }],
            }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        });

        const res = await predictComposerNextMessage({
            turns: [
                { role: 'user', text: '把接口超时问题修一下，OPENAI_API_KEY=sk-proj-1234567890abcdefghij' },
                { role: 'assistant', text: '已修复接口超时问题，单测全部通过。' },
            ],
            toolSummary: { edited: true, tests: 'passed' },
            language: 'zh',
        }, { fetchImpl: fetchMock as unknown as typeof fetch });

        expect(seenAuth).toBe('Bearer secret-test-key');
        expect(seenBody).not.toContain('sk-proj-1234567890abcdefghij');
        expect(res).toEqual({
            prediction: '把改动部署到测试环境验证一下',
            source: 'llm',
        });
    });

    it('returns fallback cleanly on HTTP failure, oversized upstream response, or caller abort without throwing', async () => {
        process.env.LMC_COMPOSER_PREDICT_API_URL = 'https://llm.example.test/v1/chat/completions';
        process.env.LMC_COMPOSER_PREDICT_MODEL = 'fast-model';

        const errFetch = vi.fn(async () => new Response('upstream error', { status: 502 }));
        const errRes = await predictComposerNextMessage({
            turns: [{ role: 'assistant', text: '已完成。' }],
            language: 'zh',
        }, { fetchImpl: errFetch as unknown as typeof fetch });
        expect(errRes).toEqual({ prediction: null, source: 'fallback' });

        const bigFetch = vi.fn(async () => new Response('x'.repeat(100_000), { status: 200 }));
        const bigRes = await predictComposerNextMessage({
            turns: [{ role: 'assistant', text: '已完成。' }],
            language: 'zh',
        }, { fetchImpl: bigFetch as unknown as typeof fetch });
        expect(bigRes).toEqual({ prediction: null, source: 'fallback' });

        const controller = new AbortController();
        controller.abort();
        const abortFetch = vi.fn();
        const abortRes = await predictComposerNextMessage({
            turns: [{ role: 'assistant', text: '已完成。' }],
            language: 'zh',
        }, { signal: controller.signal, fetchImpl: abortFetch as unknown as typeof fetch });
        expect(abortFetch).not.toHaveBeenCalled();
        expect(abortRes).toEqual({ prediction: null, source: 'fallback' });
    });
});

describe('POST /v1/lmc/marketplace/composer-predict route', () => {
    const ORIGIN = 'https://yulor.example.test';

    function buildApp() {
        const app = Fastify();
        registerMarketplaceRoutes(app, {
            origin: ORIGIN,
            verifyToken: async (token: string) => {
                if (token === 'member-web-token') return { userId: 'acct-member', kind: 'web' };
                if (token === 'session-token') return { userId: 'acct-member', kind: 'session' };
                return null;
            },
            loadAccountRole: async (userId: string) => ({
                id: userId,
                role: 'member',
                enabled: true,
                approvalPending: false,
            }),
        });
        return app;
    }

    it('accepts web tokens, rejects session tokens, and enforces per-account rate limiting', async () => {
        const app = buildApp();
        try {
            const sessionRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/composer-predict',
                headers: { authorization: 'Bearer session-token', origin: ORIGIN },
                payload: { turns: [{ role: 'assistant', text: 'Done.' }] },
            });
            expect(sessionRes.statusCode).toBe(403);

            const okRes = await app.inject({
                method: 'POST',
                url: '/v1/lmc/marketplace/composer-predict',
                headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                payload: { turns: [{ role: 'assistant', text: '已完成更新。' }], language: 'zh' },
            });
            expect(okRes.statusCode).toBe(200);
            expect(okRes.json()).toEqual({ prediction: null, source: 'unconfigured' });

            let lastBody: any = null;
            for (let i = 0; i < 25; i += 1) {
                const res = await app.inject({
                    method: 'POST',
                    url: '/v1/lmc/marketplace/composer-predict',
                    headers: { authorization: 'Bearer member-web-token', origin: ORIGIN },
                    payload: { turns: [{ role: 'assistant', text: '已完成更新。' }], language: 'zh' },
                });
                expect(res.statusCode).toBe(200);
                lastBody = res.json();
            }
            expect(lastBody).toEqual({ prediction: null, source: 'rate_limited' });
        } finally {
            await app.close();
        }
    });
});
