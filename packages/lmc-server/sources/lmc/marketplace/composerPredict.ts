import { z } from 'zod';
import { scrubSecretPatterns } from '../access/secretScrub';

/**
 * Optional server-configured fast LLM composer next-message predictor.
 *
 * Pure MIT generic OpenAI-compatible HTTP client. Opt-in by design:
 * - Active when a dedicated `LMC_COMPOSER_PREDICT_API_URL` + `LMC_COMPOSER_PREDICT_MODEL`
 *   is configured (unless explicitly disabled via `LMC_COMPOSER_PREDICT_ENABLED=false`).
 * - Or when `LMC_COMPOSER_PREDICT_ENABLED=true` explicitly opts into reusing
 *   `LMC_PROMPT_OPTIMIZER_*` so existing centers never start forwarding turns unexpectedly on upgrade.
 * When unconfigured, `isComposerPredictLlmConfigured()` returns `false` so clients skip
 * network calls completely and rely on the zero-latency local rule engine.
 */

export const ComposerPredictTurnSchema = z.object({
    role: z.enum(['user', 'assistant']),
    text: z.string().trim().min(1).max(2000),
}).strict();

export const ComposerPredictToolSummarySchema = z.object({
    edited: z.boolean().optional(),
    tests: z.enum(['none', 'passed', 'failed']).optional(),
}).strict();

export const ComposerPredictInputSchema = z.object({
    turns: z.array(ComposerPredictTurnSchema).min(1).max(6),
    toolSummary: ComposerPredictToolSummarySchema.optional(),
    language: z.enum(['zh', 'en']).optional(),
}).strict();

export type ComposerPredictInput = z.infer<typeof ComposerPredictInputSchema>;

export interface ComposerPredictResult {
    prediction: string | null;
    source: 'llm' | 'unconfigured' | 'fallback' | 'rate_limited';
}

export interface ComposerPredictLlmConfig {
    apiUrl: string;
    apiKey: string | null;
    model: string;
}

const CJK_RE = /[㐀-鿿]/;
const MAX_ZH_LEN = 64;
const MAX_EN_LEN = 120;
const MAX_RAW_PREDICTION_CHARS = 500;
const MAX_UPSTREAM_RESPONSE_BYTES = 65_536;
const LLM_TIMEOUT_MS = 4000;

/**
 * Mirror of the client destructive/high-impact action guard: never prefill one-key consent
 * when either the assistant's closing ask or the predicted reply involves irreversible actions.
 * Explicitly excludes benign terms such as 覆盖率 / 测试覆盖, 最强推理, and already-shipped 已上线.
 */
const RISKY_ACTION_RE = /删除|删掉|删了|删库|清库|清空|清除|清理掉|(?<!测试|代码|分支|行|语句)覆盖(?!率|范围|度|面|情况|不足|(?<=(?:流量|场景|功能|需求|用例)覆盖)(?:边界|缺失|缺口|占比|比例|指标)(?!表|库|数据|配置|文件|字段|值|记录))|(?<!最)强(?:制)?推(?:送)?(?!理)|合并到\s*(?:main|master)\s*并推|回滚(?:生产|线上|正式|到上|版本)|格式化(?:一下)?磁盘|移除[^\n。]{0,12}(?:表|库|数据|文件|目录|容器|镜像|分支|配置|服务)|重置(?:生产|线上|正式|数据)?库|销毁|卸载|(?<!已|已经|刚)(?:上线|发版|发布(?:到|版本|上线|正式|生产)?)(?!前请|完成|完毕|成功|效果|状态)|部署[^\n。]{0,12}到(?:生产|正式|线上)|推(?:送|到)?(?:生产|正式|线上)|\b(?:delet(?:e|ing|ed)|drop(?:ping|ped)?|wip(?:e|ing|ed)|eras(?:e|ing|ed)|truncat(?:e|ing|ed)|overwrit(?:e|ing|ten)|purg(?:e|ing|ed)|destroy(?:ing|ed)?|uninstall(?:ing|ed)?|force[- ]push|git\s+push\s+(?:-f|--force)\b|git\s+reset\s+--hard\b|rm\s+-[a-z]*r[a-z]*\b|remove\s+[^\n.]{0,24}\b(?:tables?|db|database|files?|dirs?|directories|containers?|images?|data|records?)\b|reset\s+[^\n.]{0,20}\b(?:db|database)\b|roll\s*back\s+[^\n.]{0,20}\b(?:prod\w*|release|deployment|previous)\b|deploy\s+[^\n.]{0,20}\bto\s+prod\w*\b|publish\s+(?:the\s+)?release\b)\b/i;

/** Reject model outputs that accidentally speak in the assistant's voice instead of the user's. */
const ASSISTANT_VOICE_RE = /^(?:(?:好的|没问题|当然|明白)[，,]?\s*我(?:来|马上|立刻|现在|可以|先)(?:帮你|为您|给你|处理|继续)|我可以(?:帮你|为您|提供)|如果您?(?:还有|需要)|请问(?:您|你)?还有|Sure,\s*I(?:'ll| can| will)|I(?:'ll| can| would be happy to) help|Here(?:'s| is)|As an AI\b|Let me know if you)/i;

function isValidHttpUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

export function resolveComposerPredictConfig(): ComposerPredictLlmConfig | null {
    const enabledFlag = process.env.LMC_COMPOSER_PREDICT_ENABLED?.trim().toLowerCase();
    if (enabledFlag === 'false' || enabledFlag === '0' || enabledFlag === 'off') {
        return null;
    }

    const dedicatedUrl = process.env.LMC_COMPOSER_PREDICT_API_URL?.trim() || '';
    const dedicatedModel = process.env.LMC_COMPOSER_PREDICT_MODEL?.trim() || '';
    const dedicatedKey = process.env.LMC_COMPOSER_PREDICT_API_KEY?.trim() || '';

    if (dedicatedUrl) {
        if (!dedicatedModel || !isValidHttpUrl(dedicatedUrl)) return null;
        return {
            apiUrl: dedicatedUrl,
            apiKey: dedicatedKey || null,
            model: dedicatedModel,
        };
    }

    // Opt-in gate: only reuse LMC_PROMPT_OPTIMIZER_* when the operator explicitly enables it.
    const explicitOptIn = enabledFlag === 'true' || enabledFlag === '1' || enabledFlag === 'on';
    if (!explicitOptIn) return null;

    const fallbackUrl = process.env.LMC_PROMPT_OPTIMIZER_API_URL?.trim() || '';
    const fallbackModel = dedicatedModel || process.env.LMC_PROMPT_OPTIMIZER_MODEL?.trim() || '';
    const fallbackKey = dedicatedKey || process.env.LMC_PROMPT_OPTIMIZER_API_KEY?.trim() || '';
    if (!fallbackUrl || !fallbackModel || !isValidHttpUrl(fallbackUrl)) {
        return null;
    }
    return {
        apiUrl: fallbackUrl,
        apiKey: fallbackKey || null,
        model: fallbackModel,
    };
}

export function isComposerPredictLlmConfigured(): boolean {
    return resolveComposerPredictConfig() !== null;
}

/** Scrub common credential patterns before forwarding conversation snippets to an LLM endpoint. */
export function scrubSensitiveText(text: string): string {
    return scrubSecretPatterns(text, 8_000);
}

/** True when the closing part of the assistant's reply involves a risky/destructive action. */
export function hasRiskyClosing(text: string): boolean {
    const tail = text.trim().split('\n').filter((line) => line.trim()).slice(-5).join('\n').slice(-600);
    return RISKY_ACTION_RE.test(tail);
}

function detectChinese(input: ComposerPredictInput): boolean {
    if (input.language === 'zh') return true;
    if (input.language === 'en') return false;
    for (let i = input.turns.length - 1; i >= 0; i -= 1) {
        if (CJK_RE.test(input.turns[i].text)) return true;
    }
    return false;
}

function parsePredictionJson(rawContent: string): string | null {
    const trimmed = rawContent.slice(0, 2000).trim();
    if (!trimmed) return null;
    const candidates = [trimmed];
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fenced?.[1]) candidates.push(fenced[1].trim());
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
        candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
    }
    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate) as { prediction?: unknown } | null;
            if (parsed && typeof parsed === 'object') {
                if (parsed.prediction === null) return null;
                if (typeof parsed.prediction === 'string') return parsed.prediction;
            }
        } catch {
            // Try next candidate shape.
        }
    }
    return null;
}

export function sanitizePredictedReply(raw: string | null | undefined, zh: boolean): string | null {
    if (typeof raw !== 'string') return null;
    // Cap length before running any regex so a misbehaving upstream payload stays strictly linear.
    const bounded = raw.length > MAX_RAW_PREDICTION_CHARS ? raw.slice(0, MAX_RAW_PREDICTION_CHARS) : raw;
    const firstLine = bounded.replace(/\r/g, '').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
    const cleaned = firstLine
        .replace(/^["'“”‘’「」『』`]+|["'“”‘’「」『』`]+$/g, '')
        .replace(/^(?:[-•*]|\d{1,2}[.、)）])\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[\s。．.！!；;：:，,、]+$/, '');

    if (cleaned.length < 2) return null;
    if (cleaned.length > (zh ? MAX_ZH_LEN : MAX_EN_LEN)) return null;
    if (RISKY_ACTION_RE.test(cleaned)) return null;
    if (ASSISTANT_VOICE_RE.test(cleaned)) return null;
    return cleaned;
}

function buildCompactConversation(input: ComposerPredictInput): string {
    const turns = input.turns.slice(-4);
    const lines = turns.map((turn, idx) => {
        const isLast = idx === turns.length - 1;
        const limit = isLast ? 1400 : 420;
        const scrubbed = scrubSensitiveText(turn.text).replace(/\s+/g, ' ').trim();
        const snippet = scrubbed.length > limit
            ? (isLast ? `...${scrubbed.slice(-limit)}` : `${scrubbed.slice(0, limit)}...`)
            : scrubbed;
        return `${turn.role === 'user' ? 'User' : 'Assistant'}: ${snippet}`;
    });
    if (input.toolSummary) {
        const bits: string[] = [];
        if (input.toolSummary.edited) bits.push('files_edited=true');
        if (input.toolSummary.tests && input.toolSummary.tests !== 'none') {
            bits.push(`tests=${input.toolSummary.tests}`);
        }
        if (bits.length > 0) {
            lines.push(`ToolSignals: ${bits.join(', ')}`);
        }
    }
    return lines.join('\n');
}

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string | null> {
    const contentLength = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        return null;
    }
    const reader = res.body?.getReader?.();
    if (!reader) {
        const text = await res.text();
        return text.length > maxBytes ? text.slice(0, maxBytes) : text;
    }
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > maxBytes) {
                await reader.cancel().catch(() => {});
                return null;
            }
            chunks.push(value);
        }
    } finally {
        reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
}

export async function predictComposerNextMessage(
    input: ComposerPredictInput,
    options?: { signal?: AbortSignal; fetchImpl?: typeof fetch },
): Promise<ComposerPredictResult> {
    const config = resolveComposerPredictConfig();
    if (!config) {
        return { prediction: null, source: 'unconfigured' };
    }

    const lastTurn = input.turns[input.turns.length - 1];
    if (!lastTurn || lastTurn.role !== 'assistant') {
        return { prediction: null, source: 'fallback' };
    }

    // Refuse to generate a one-key confirmation when the assistant's closing turn involves destructive/production-risk actions.
    if (hasRiskyClosing(lastTurn.text)) {
        return { prediction: null, source: 'fallback' };
    }

    const zh = detectChinese(input);
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    if (options?.signal) {
        if (options.signal.aborted) {
            return { prediction: null, source: 'fallback' };
        }
        options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);

    try {
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
        };
        if (config.apiKey) {
            headers.Authorization = `Bearer ${config.apiKey}`;
        }
        const fetchFn = options?.fetchImpl ?? fetch;
        const res = await fetchFn(config.apiUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                model: config.model,
                temperature: 0.25,
                max_tokens: 96,
                response_format: { type: 'json_object' },
                messages: [
                    {
                        role: 'system',
                        content: [
                            'You predict the single most likely next message the HUMAN USER will type into the chat input box after reading the assistant reply.',
                            `Write strictly from the user's first-person voice in ${zh ? 'concise natural Simplified Chinese (<= 45 chars)' : 'concise natural English (<= 95 chars)'}.`,
                            'Output strict JSON only: {"prediction": string | null}.',
                            'Rules:',
                            '1. Match the conversation context directly (accept an offer, pick the recommended option, ask for a concrete follow-up/check/next step).',
                            '2. Return {"prediction": null} if the turn needs no follow-up (greeting/thanks/closed trivial Q&A) or if agreeing would trigger a destructive/irreversible/production-release action (delete, drop, wipe, overwrite, reset DB, force-push, production deploy/rollback).',
                            '3. Single short sentence, no quotes, no markdown, no explanation, never speak as the assistant.',
                        ].join('\n'),
                    },
                    {
                        role: 'user',
                        content: buildCompactConversation(input),
                    },
                ],
            }),
            signal: controller.signal,
        });

        if (!res.ok) {
            return { prediction: null, source: 'fallback' };
        }
        const rawBody = await readBoundedResponseText(res, MAX_UPSTREAM_RESPONSE_BYTES);
        if (!rawBody) {
            return { prediction: null, source: 'fallback' };
        }
        const data = JSON.parse(rawBody) as { choices?: Array<{ message?: { content?: unknown } }> };
        const rawContent = data?.choices?.[0]?.message?.content;
        if (typeof rawContent !== 'string') {
            return { prediction: null, source: 'fallback' };
        }
        const parsed = parsePredictionJson(rawContent);
        const sanitized = sanitizePredictedReply(parsed, zh);
        return { prediction: sanitized, source: 'llm' };
    } catch {
        return { prediction: null, source: 'fallback' };
    } finally {
        clearTimeout(timer);
        if (options?.signal) {
            options.signal.removeEventListener('abort', onExternalAbort);
        }
    }
}
