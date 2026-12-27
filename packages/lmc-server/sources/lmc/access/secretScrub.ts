/**
 * Shared secret redaction patterns used across server features that forward or store
 * conversation snippets (liaison digests, optional composer prediction LLM, etc.).
 */

const SECRET_KEY_CORE = '(?:api[_-]?key|app[_-]?secret|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|access[_-]?key|secret[_-]?key|passphrase|password|passwd|pwd|secret|token)';
const BASE64_LINE_RE = /^[A-Za-z0-9+/=]{1,128}$/;

/**
 * Linear-time PEM private-key scrubber covering complete blocks, BEGIN-only clipped blocks,
 * and END-only clipped blocks (regardless of whether the final base64 line is shorter than 16 chars).
 */
export function stripPemKeyBlocksLinear(text: string): string {
    if (!text.includes('PRIVATE KEY-----')) return text;

    // Pass 1: strip from -----BEGIN ... PRIVATE KEY----- through matching END (or EOF if clipped).
    let out = '';
    let pos = 0;
    while (pos < text.length) {
        const beginIdx = text.indexOf('-----BEGIN ', pos);
        if (beginIdx < 0) {
            out += text.slice(pos);
            break;
        }
        const beginLineEnd = text.indexOf('\n', beginIdx);
        const headerEnd = beginLineEnd < 0 ? text.length : beginLineEnd;
        const headerLine = text.slice(beginIdx, headerEnd);
        if (!/^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----\r?$/.test(headerLine)) {
            out += text.slice(pos, beginIdx + 11);
            pos = beginIdx + 11;
            continue;
        }
        out += text.slice(pos, beginIdx) + '[REDACTED_KEY]';
        const endMarkerIdx = text.indexOf('-----END ', headerEnd);
        if (endMarkerIdx < 0) {
            // Clipped tail without END line: drop the rest of the key body.
            pos = text.length;
            break;
        }
        const endLineEnd = text.indexOf('\n', endMarkerIdx);
        const footerEnd = endLineEnd < 0 ? text.length : endLineEnd;
        const footerLine = text.slice(endMarkerIdx, footerEnd);
        if (/^-----END [A-Z0-9 ]*PRIVATE KEY-----\r?$/.test(footerLine)) {
            pos = footerEnd;
        } else {
            pos = text.length;
            break;
        }
    }

    // Pass 2: strip orphan END-only clipped blocks by walking backwards over contiguous base64 lines.
    if (!out.includes('-----END ')) return out;
    const lines = out.split('\n');
    const redacted = new Array<boolean>(lines.length).fill(false);
    for (let i = 0; i < lines.length; i += 1) {
        const trimmed = lines[i].trim();
        if (!/^-----END [A-Z0-9 ]*PRIVATE KEY-----$/.test(trimmed)) continue;
        redacted[i] = true;
        let j = i - 1;
        while (j >= 0) {
            const candidate = lines[j].trim();
            if (!candidate) { j -= 1; continue; }
            if (BASE64_LINE_RE.test(candidate)) {
                redacted[j] = true;
                j -= 1;
            } else {
                break;
            }
        }
    }
    const rebuilt: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
        if (redacted[i]) {
            if (rebuilt[rebuilt.length - 1] !== '[REDACTED_KEY]') {
                rebuilt.push('[REDACTED_KEY]');
            }
        } else {
            rebuilt.push(lines[i]);
        }
    }
    return rebuilt.join('\n');
}

export const COMMON_SECRET_SCRUB_PATTERNS: ReadonlyArray<{ re: RegExp; repl: string }> = [
    // URI credentials: mysql://user:pass@host, amqp://user:pass@host, https://user:pass@host, redis://:pass@host
    { re: /\b([a-z][a-z0-9+.-]{1,15}:\/\/)[^/\s:@]*:[^/\s@]+@/gi, repl: '$1[REDACTED]@' },
    // Bare JWTs (3 base64url segments starting with eyJ)
    { re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, repl: '[REDACTED]' },
    // HTTP Authorization & Cookie headers (strictly scoped so prose "basic functionality" or "Cookie: bug fixed" stays intact)
    { re: /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi, repl: 'Bearer [REDACTED]' },
    { re: /\b(Authorization\s*:\s*Basic\s+)[A-Za-z0-9+/=]{8,}/gi, repl: '$1[REDACTED]' },
    { re: /\b((?:Set-)?Cookie\s*:\s*)(?=[^\r\n;]{1,80}=[^\s;])[^\r\n]{4,}/gi, repl: '$1[REDACTED]' },
    // CLI credential flags: --password <pw>, --token=<tok>, mysql -p<pw>
    { re: /(--(?:password|passwd|passphrase|token|api[-_]?key|secret)\s*(?:=|\s)\s*)(?:"[^"\r\n]+"|'[^'\r\n]+'|[^\s"';]{3,})/gi, repl: '$1[REDACTED]' },
    { re: /(\bmysql(?:dump)?\b[^\r\n]{0,120}\s-p)[^\s"';]{3,}/gi, repl: '$1[REDACTED]' },
    // Common provider API key prefixes
    { re: /\bsk-[A-Za-z0-9_-]{12,}\b/g, repl: '[REDACTED]' },
    { re: /\bAKIA[0-9A-Z]{16}\b/g, repl: '[REDACTED]' },
    { re: /\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, repl: '[REDACTED]' },
    { re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, repl: '[REDACTED]' },
    { re: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g, repl: '[REDACTED]' },
    { re: /\bAIza[0-9A-Za-z_-]{28,}\b/g, repl: '[REDACTED]' },
    // JSON, escaped-JSON, and single-quoted dict values for secret-like keys (supports apiKey, DB_PASSWORD, Cookie, etc.)
    {
        re: new RegExp(`"([A-Za-z0-9_-]*(?:${SECRET_KEY_CORE}|cookie)[A-Za-z0-9_-]*)"\\s*:\\s*(?:"(?:[^"\\\\]|\\\\.)+"|[0-9]{4,})`, 'gi'),
        repl: '"$1":"[REDACTED]"',
    },
    {
        re: new RegExp(`\\\\"([A-Za-z0-9_-]*${SECRET_KEY_CORE}[A-Za-z0-9_-]*)\\\\"\\s*:\\s*\\\\"(?:[^"\\\\]|\\\\(?!").)+\\\\"`, 'gi'),
        repl: '\\"$1\\":\\"[REDACTED]\\"',
    },
    {
        re: new RegExp(`'([A-Za-z0-9_-]*${SECRET_KEY_CORE}[A-Za-z0-9_-]*)'\\s*:\\s*'(?:[^'\\\\]|\\\\.)+'`, 'gi'),
        repl: "'$1':'[REDACTED]'",
    },
    // Env / KV / query-string credentials: OPENAI_API_KEY=..., DB_PASSWORD=..., client_secret=..., passphrase=..., token=...
    {
        re: new RegExp(`(^|[\\s"'(\\[{,;?&])([A-Za-z0-9_-]*${SECRET_KEY_CORE}[A-Za-z0-9_-]*)\\s*[:：=]\\s*(?:"(?:[^"\\\\]|\\\\.)+(?:"|$)|'(?:[^'\\\\]|\\\\.)+(?:'|$)|[^\\s"',;&}\\]]{3,})`, 'gi'),
        repl: '$1$2=[REDACTED]',
    },
    // Chinese-labeled secrets (including colon/equals, space-separated "数据库密码 xxx", and Markdown table "| 密码 | xxx |")
    {
        re: /(密码|口令|密钥|秘钥|令牌|私钥|访问凭证)(?:\s*[:：=|]\s*|\s*(?:是|为)(?!否)(?:\s+|(?=[A-Za-z0-9@!#$%^&*_-]{4,}))|\s+(?=[A-Za-z0-9@!#$%^&*_-]{4,}))["'「『]?[^\s"',;|，。；」』]{3,}["'」』]?/g,
        repl: '$1：[REDACTED]',
    },
];

export const LOCAL_PATH_SCRUB_PATTERN: { re: RegExp; repl: string } = {
    re: /(?:file:\/\/\/[^\s"'<>)\],;，。；]+|(?<![A-Za-z0-9._/-])(?:~\/[^\s"'<>)\],;，。；]+|\/(?:Users|home|Volumes|etc|var|opt|root|data|srv|tmp|private|mnt|usr|Library)\/[^\s"'<>)\],;，。；]+|[A-Za-z]:[\\/][^\s"'<>)\],;，。；]+))/g,
    repl: '[path-redacted]',
};

/** Scrubs common credentials/tokens from text in guaranteed linear time while keeping surrounding prose intact. */
export function scrubSecretPatterns(raw: string, maxInputChars = 16_000): string {
    const bounded = raw.length > maxInputChars ? raw.slice(-maxInputChars) : raw;
    let text = stripPemKeyBlocksLinear(bounded.replace(/\r\n?/g, '\n'));
    for (const { re, repl } of COMMON_SECRET_SCRUB_PATTERNS) {
        text = text.replace(re, repl);
    }
    return text;
}
