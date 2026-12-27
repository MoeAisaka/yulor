import { z } from 'zod';

/**
 * Ephemeral in-session sleep / scheduled wait state published via `agentState.sleepState`
 * by CLI runners (Antigravity `schedule`, Claude `ScheduleWakeup` / `CronCreate`, etc.)
 * so clients can render a calm live countdown capsule while the session waits to wake.
 */
export const AgentSleepStateSchema = z.object({
    kind: z.enum(['timer', 'cron', 'wakeup']),
    startedAt: z.number().int().positive(),
    wakeAt: z.number().int().positive().nullable().optional(),
    label: z.string().max(120).optional(),
    cronExpression: z.string().max(64).optional(),
    count: z.number().int().min(1).max(64).optional(),
});

export type AgentSleepState = z.infer<typeof AgentSleepStateSchema>;

const MAX_SLEEP_LABEL_INPUT_CHARS = 2_000;
const REDACT_SLEEP_LABEL_RE = /(?:\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s，。；、）)】]+|\bwww\.[^\s，。；、）)】]+|["']?[\w-]{0,32}(?:api[\s_-]?key|token|secret|password|passwd|authorization|密码|口令|密钥|令牌)["']?\s{0,8}[:=：]\s{0,8}(?:(?:Bearer|Basic)\s{1,8})?["']?[^\s"',，]+["']?|\b(?:Bearer|Basic)\s{1,8}[\w.~+/=-]{8,}|\b(?:(?:sk|rk|pk)[-_]|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|AKIA|AIza)[\w.-]{8,}|\beyJ[\w-]{4,}\.[\w.-]{4,})/gi;

/**
 * Produces a concise, single-line, secret-safe label (<= 80 chars) for the sleep capsule
 * from a raw timer/cron prompt or reason.
 */
export function sanitizeSleepLabel(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    let bounded = raw.length > MAX_SLEEP_LABEL_INPUT_CHARS ? raw.slice(0, MAX_SLEEP_LABEL_INPUT_CHARS) : raw;
    if (bounded.length > 0) {
        const lastCode = bounded.charCodeAt(bounded.length - 1);
        if (lastCode >= 0xD800 && lastCode <= 0xDBFF) {
            bounded = bounded.slice(0, -1);
        }
    }
    const firstLine = bounded
        .split(/\r?\n/)
        .map((line) => line.replace(/^[#>*\-\s]+/, '').trim())
        .find((line) => line.length > 0);
    if (!firstLine) return undefined;
    // Strip markdown wrappers before redaction so split tokens like `s**k-...` are still caught,
    // and strip underscores afterwards so `api_key` / `github_pat_` patterns match intact.
    const cleaned = firstLine
        .replace(/[`*~[\]]/g, '')
        .replace(REDACT_SLEEP_LABEL_RE, '')
        .replace(/_/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return undefined;
    if (cleaned.length <= 80) return cleaned;
    // Slice cleanly by whole code points so surrogate pairs (emoji) are never split.
    let out = '';
    for (const ch of cleaned) {
        if (out.length + ch.length > 79) break;
        out += ch;
    }
    return `${out.trimEnd()}…`;
}
