import { AccessError } from '../policy';

export type BotSessionFailure = 'session_invalid' | 'session_retry';
const notices: Record<BotSessionFailure, string> = {
    session_invalid: '原会话已无法继续，请重新发送刚才的消息。',
    session_retry: '本轮暂时无法完成，请稍后重新发送刚才的消息。',
};

export const botSessionError = (kind: BotSessionFailure) => new AccessError(409, kind, notices[kind]);

export function botErrorText(error: unknown, fallback = '处理这条消息时出了点问题，请稍后重试。'): string {
    if (error instanceof AccessError) {
        if (error.code === 'agent_upgrade_required') return '当前设备版本过旧，请升级 Yulor 后重试。';
        if (error.code === 'session_offline') return '会话已断开，请稍后重试。';
        if (error.code === 'session_busy') return '这个会话正在执行任务，请等它完成后再试。';
        if (error.code === 'resume_failed' || error.code === 'session_retry') return notices.session_retry;
        if (error.code === 'session_invalid') return notices.session_invalid;
        if (error.status === 429) return '请求过于频繁，请稍后重试。';
        if (/[\u3400-\u9fff]/u.test(error.message) && !/(?:https?:\/\/|(?:token|secret|password)\s*[:=]|\bat\s+\S+\s+\()/i.test(error.message)) return error.message;
    }
    return fallback;
}

// Standalone transport/runner diagnostics only. An explanation that mentions a failure
// or an example inside a code block should stay intact.
const transportFailure = /^(?:(?:API|Internal Server|Network|Authentication|Rate Limit|Provider|Transport|Upstream) Error(?:[: ]|$)|(?:request|connection|network request|fetch|authentication|stream|upstream request) (?:failed|timed out|timeout|reset|refused|disconnected)\b|stream disconnected before completion\b|socket hang up\b|(?:rate limit|quota) exceeded\b|too many requests\b|(?:401 Unauthorized|403 Forbidden|429 Too Many Requests|50[0234] (?:Bad Gateway|Internal Server Error|Service Unavailable|Gateway Timeout))\b|(?:ECONNRESET|ETIMEDOUT|ECONNREFUSED|ENOTFOUND)\b)/i;
const engineLabel = /^(?:Antigravity|Codex|Claude(?: Code)?|Gemini|OpenClaw)(?: error| 未完成本次请求)?\s*[:：]\s*/i;
const runnerLead = /^(?:(?:Antigravity|Codex|Claude(?: Code)?) did not complete the turn|Error)\s*:\s*/i;
const missing = /^(?:(?:Antigravity )?conversation not found on this machine(?: or belongs to another app)?|(?:conversation|session|thread) not found|failed to read session(?:\s+["']?[\w.-]+["']?)?|no conversation found with session ID:?\s+[\w-]+|no rollout found for thread id:?\s+[\w-]+|(?:retry, or )?load it with session\/load)(?=$|[.,:;(]|\s+\()/i;
const loadError = /^(?:(?:ACP )?session\/(?:load|resume)\s*(?:failed\b|error\b|:|$)|failed to (?:load|resume) (?:the |Codex )?(?:session|thread)\b)/i;

// A status line can straddle observer messages. Hold a possible prefix out of the live card until
// it resolves. Ordinary answers remain in the transcript and are displayed in full on finalization.
const noticeStarts = ['antigravity conversation not found on this machine', 'conversation not found', 'session not found',
    'thread not found', 'failed to read session', 'no conversation found with session id', 'no rollout found for thread id',
    'retry, or load it with session/load', 'load it with session/load', 'acp session/load failed', 'session/load failed',
    'session/resume failed', 'failed to load session', 'failed to resume session', 'failed to resume codex thread',
    'api error:', 'stream disconnected before completion', 'network error:', 'fetch failed', 'request timed out',
    'codex did not complete the turn:', 'claude did not complete the turn:', 'antigravity did not complete the turn:', 'antigravity:', 'claude code:', 'claude:', 'codex:', 'error:'];

function classifyLine(raw: string): BotSessionFailure | 'prefix' | null {
    const detail = raw.replace(engineLabel, '').replace(runnerLead, '');
    if (detail === notices.session_invalid || missing.test(detail)) return 'session_invalid';
    if (loadError.test(detail)) {
        return /\b(?:(?:session|thread|conversation) (?:not found|does not exist)|no rollout found|failed to read session|load it with session\/load)\b|:\s*not found[.!]?$/i.test(detail)
            || (/session\/(?:load|resume)/i.test(detail) && /-32002\b/.test(detail))
            ? 'session_invalid' : 'session_retry';
    }
    if (transportFailure.test(detail.replace(/^(?:TypeError|AbortError|TimeoutError)\s*:\s*/i, ''))
        || /^(?:Codex app-server (?:disconnected|exited)|Claude Code process exited with code|(?:TimeoutError|AbortError):)/i.test(raw)) return 'session_retry';
    if (raw && raw.length < 256 && noticeStarts.some(lead => lead.startsWith(detail.toLowerCase()))) return 'prefix';
    // A known runner failure without evidence of a missing session should preserve the binding.
    if (/^(?:Antigravity|Codex|Claude(?: Code)?) (?:did not complete the turn(?:[:.;]|$)|turn timed out[:.]|quota or rate limit reached[:.]|OAuth token expired mid-turn\b)/i.test(raw.replace(engineLabel, ''))
        || /^(?:Antigravity|Codex|Claude(?: Code)?) error:\s*\S/i.test(raw)) return 'session_retry';
    return null;
}

/** Runner notices are stand-alone lines. Keep explanations, code samples and private frames as content. */
export function createBotSessionNoticeReader() {
    let fence = '';
    let privateFrame = false;
    let prefix = '';
    return {
        hasPrefix: () => !!prefix,
        read(text: string): BotSessionFailure | null {
            for (const line of text.split('\n')) {
                const raw = line.trim();
                if (!raw) continue;
                const prior = prefix;
                prefix = '';
                const marker = /^(`{3,}|~{3,})/.exec(raw)?.[1];
                if (marker) {
                    if (!fence) fence = marker;
                    else if (marker.startsWith(fence)) fence = '';
                    continue;
                }
                if (fence) continue;
                if (/<untrusted-specialist-input\b/i.test(raw)) privateFrame = true;
                if (privateFrame) {
                    if (/<\/untrusted-specialist-input\b[^>]*>/i.test(raw)) privateFrame = false;
                    continue;
                }
                for (const candidate of prior ? [prior + ' ' + raw, prior + raw, raw] : [raw]) {
                    const result = classifyLine(candidate);
                    if (result === 'prefix') {
                        if (!prefix) prefix = candidate;
                    } else if (result) return result;
                }
            }
            return null;
        },
    };
}

export function readBotSessionFailure(text: unknown): BotSessionFailure | null {
    return typeof text === 'string' ? createBotSessionNoticeReader().read(text) : null;
}

export function caughtBotSessionFailure(error: unknown): BotSessionFailure | null {
    if (error instanceof AccessError) {
        if (error.code === 'session_invalid' || error.code === 'session_retry') return error.code;
        if (error.code === 'session_unavailable' || error.code === 'session_not_found') return 'session_invalid';
    }
    return readBotSessionFailure(error instanceof Error ? error.message : error);
}
