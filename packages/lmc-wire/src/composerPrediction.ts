/**
 * Inline main-model next-reply prediction protocol (`<!-- yulor-next: ... -->`).
 *
 * Shared across `lmc-app`, `lmc-server`, and `lmc-cli` so prompt injection,
 * streaming/copy/forward stripping, and prediction extraction never drift.
 */

export const COMPOSER_PREDICTION_PROMPT_HEADER = '# Next-Reply Prediction';
export const COMPOSER_PREDICTION_TAG = 'yulor-next';

const MAX_INLINE_PREDICTION_RAW_CHARS = 240;
const MAX_MULTILINE_TAG_LINES = 5;
const MAX_MULTILINE_TAG_CHARS = 320;
const TAG_PREFIX_TARGET = `${COMPOSER_PREDICTION_TAG}:`;

/** Strict O(n) trailing space/tab trimmer — avoids JS regex quadratic scan on huge whitespace prefixes. */
function trimTrailingHorizontalSpace(text: string): string {
    let end = text.length;
    while (end > 0) {
        const code = text.charCodeAt(end - 1);
        if (code !== 32 && code !== 9) break;
        end -= 1;
    }
    return end === text.length ? text : text.slice(0, end);
}

/**
 * Returns the static system-prompt instruction for interactive human chat turns when
 * composer input prediction is enabled, or an empty string when disabled.
 */
export function composerPredictionPrompt(enabled: boolean): string {
    if (!enabled) return '';
    return [
        COMPOSER_PREDICTION_PROMPT_HEADER,
        'At the very end of every normal interactive reply (including explanations, diagnostics, status summaries, reports, completed work, questions, choices, and plans), append one hidden HTML comment on its own final line:',
        '<!-- yulor-next: one short likely next message in the user\'s first-person voice -->',
        'Rules:',
        '- Default to emitting it so the user gets a useful one-tap follow-up or next step in their own first-person voice, matching their language and tone (<= 40 Chinese chars or <= 85 English chars, single line, no quotes, no markdown).',
        '- Omit the comment ONLY when the reply is a bare greeting/thanks/goodbye with nothing actionable, OR when agreeing would trigger a destructive, irreversible, or production-release action (delete, wipe, overwrite, reset, force-push, roll back, or deploy to production).',
        '- Never mention or explain this comment in your reply.',
    ].join('\n');
}

/**
 * Compact single-line reminder appended to follow-up interactive turns in stateful CLIs
 * (Antigravity, Codex, Gemini) so context compaction, backend restarts, and long conversations
 * never drop the inline prediction rule while leaving earlier prefix caches completely intact.
 */
export function composerPredictionTurnReminder(): string {
    return `${COMPOSER_PREDICTION_PROMPT_HEADER}: end with one final line <!-- ${COMPOSER_PREDICTION_TAG}: short user-voice next message --> (<=40 ZH / <=85 EN chars, no quotes/markdown; omit only for bare greetings or destructive/prod-release asks; never mention).`;
}

/**
 * Emitted once in stateful sessions (e.g. Antigravity) if the user turns off
 * composer input prediction mid-conversation after it was previously enabled.
 */
export function composerPredictionDisabledNotice(): string {
    return `${COMPOSER_PREDICTION_PROMPT_HEADER}\nDisabled by the user. Do not append <!-- ${COMPOSER_PREDICTION_TAG}: ... --> comments to replies.`;
}

function parseOpeningFence(line: string): { char: string; len: number } | null {
    const match = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) return null;
    const fence = match[1];
    const info = match[2] ?? '';
    if (fence[0] === '`' && info.includes('`')) return null;
    return { char: fence[0], len: fence.length };
}

function isClosingFence(line: string, char: string, len: number): boolean {
    const match = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    return Boolean(match && match[1][0] === char && match[1].length >= len);
}

/**
 * Returns [start, end) ranges of inline backtick code spans on a single line in strict O(n).
 * Pre-indexes tick runs by length so unmatched backticks never trigger quadratic rescans.
 */
function findInlineCodeRanges(line: string): Array<[number, number]> {
    if (!line.includes('`')) return [];
    const runsByLen = new Map<number, number[]>();
    const runs: Array<{ start: number; len: number }> = [];
    for (let i = 0; i < line.length;) {
        if (line[i] !== '`') {
            i += 1;
            continue;
        }
        let len = 0;
        while (i + len < line.length && line[i + len] === '`') len += 1;
        runs.push({ start: i, len });
        const list = runsByLen.get(len);
        if (list) list.push(i);
        else runsByLen.set(len, [i]);
        i += len;
    }
    const ranges: Array<[number, number]> = [];
    const cursorByLen = new Map<number, number>();
    let minPos = 0;
    for (const run of runs) {
        if (run.start < minPos) continue;
        const positions = runsByLen.get(run.len)!;
        let idx = cursorByLen.get(run.len) ?? 0;
        while (idx < positions.length && positions[idx] <= run.start) idx += 1;
        cursorByLen.set(run.len, idx);
        if (idx < positions.length) {
            const closeEnd = positions[idx] + run.len;
            ranges.push([run.start, closeEnd]);
            cursorByLen.set(run.len, idx + 1);
            minPos = closeEnd;
        }
    }
    return ranges;
}

function isInsideRanges(index: number, ranges: ReadonlyArray<[number, number]>): boolean {
    for (const [start, end] of ranges) {
        if (index >= start && index < end) return true;
        if (start > index) break;
    }
    return false;
}

interface LineTagScan {
    cleanedLine: string;
    changed: boolean;
    /** Complete prediction payload if this line ended with a valid `<!-- yulor-next: ... -->` tag. */
    trailingPrediction: string | null;
    /** Set when an unclosed `<!-- yulor-next` opener starts on this line and may close on a later line. */
    unclosedYulorNextTail: string | null;
}

function scanProseLine(line: string, isFinalLine: boolean, streaming: boolean): LineTagScan {
    if (isFinalLine && streaming && /^[ \t]*<(?:!-?)?[ \t]*$/.test(line)) {
        return { cleanedLine: '', changed: true, trailingPrediction: null, unclosedYulorNextTail: null };
    }
    if (!line.includes('<!--')) {
        if (isFinalLine && streaming) {
            const partialInline = /[ \t]*<!-?[ \t]*$/.exec(line);
            if (partialInline) {
                const codeRanges = findInlineCodeRanges(line);
                if (!isInsideRanges(partialInline.index, codeRanges)) {
                    return { cleanedLine: line.slice(0, partialInline.index), changed: true, trailingPrediction: null, unclosedYulorNextTail: null };
                }
            }
        }
        return { cleanedLine: line, changed: false, trailingPrediction: null, unclosedYulorNextTail: null };
    }

    const codeRanges = findInlineCodeRanges(line);
    let out = '';
    let pos = 0;
    let changed = false;
    let trailingPrediction: string | null = null;
    let unclosedYulorNextTail: string | null = null;
    // Cache `-->` search so repeated unclosed `<!--` tokens stay strictly O(n) (never rescan when -1).
    let nextCloseIdx = line.indexOf('-->');

    while (pos < line.length) {
        const openIdx = line.indexOf('<!--', pos);
        if (openIdx < 0) {
            out += line.slice(pos);
            break;
        }
        if (isInsideRanges(openIdx, codeRanges)) {
            out += line.slice(pos, openIdx + 4);
            pos = openIdx + 4;
            continue;
        }

        const afterOpen = openIdx + 4;
        let cursor = afterOpen;
        while (cursor < line.length && (line[cursor] === ' ' || line[cursor] === '\t')) cursor += 1;

        if (nextCloseIdx !== -1 && nextCloseIdx < cursor) {
            nextCloseIdx = line.indexOf('-->', cursor);
        }
        const closeIdx = nextCloseIdx;
        if (closeIdx >= 0) {
            const inner = line.slice(cursor, closeIdx);
            const lowerInner = inner.toLowerCase();
            if (lowerInner.startsWith(COMPOSER_PREDICTION_TAG)) {
                let colonCursor = COMPOSER_PREDICTION_TAG.length;
                while (colonCursor < inner.length && (inner[colonCursor] === ' ' || inner[colonCursor] === '\t')) colonCursor += 1;
                if (inner[colonCursor] === ':') {
                    const payload = inner.slice(colonCursor + 1).trim();
                    const afterClose = closeIdx + 3;
                    const restAfterTag = line.slice(afterClose).trim();
                    if (payload.length > 0 && payload.length <= MAX_INLINE_PREDICTION_RAW_CHARS && restAfterTag.length === 0) {
                        trailingPrediction = payload;
                    }
                    // Strip the tag and trim horizontal gap immediately preceding it when inline.
                    let prefix = line.slice(pos, openIdx);
                    if (restAfterTag.length === 0) {
                        prefix = trimTrailingHorizontalSpace(prefix);
                    }
                    out += prefix;
                    pos = afterClose;
                    changed = true;
                    continue;
                }
            }
            // Ordinary HTML comment: preserve verbatim.
            out += line.slice(pos, closeIdx + 3);
            pos = closeIdx + 3;
            continue;
        }

        // Unclosed `<!--` on this line: inspect only a fixed-length prefix so repeated unclosed tokens stay O(n).
        const remainingLen = line.length - cursor;
        const head = line.slice(cursor, cursor + TAG_PREFIX_TARGET.length + 1).toLowerCase();
        const isYulorNextOpen = head.startsWith(COMPOSER_PREDICTION_TAG)
            && (remainingLen === COMPOSER_PREDICTION_TAG.length
                || head[COMPOSER_PREDICTION_TAG.length] === ':'
                || head[COMPOSER_PREDICTION_TAG.length] === ' '
                || head[COMPOSER_PREDICTION_TAG.length] === '\t');
        const isStreamingPrefix = isFinalLine && streaming && remainingLen <= TAG_PREFIX_TARGET.length && (
            remainingLen === 0
            || TAG_PREFIX_TARGET.startsWith(head)
        );
        if (isYulorNextOpen || isStreamingPrefix) {
            out += trimTrailingHorizontalSpace(line.slice(pos, openIdx));
            if (isYulorNextOpen) {
                unclosedYulorNextTail = line.slice(cursor);
            }
            pos = line.length;
            changed = true;
            break;
        }

        out += line.slice(pos, openIdx + 4);
        pos = openIdx + 4;
    }

    return { cleanedLine: out, changed, trailingPrediction, unclosedYulorNextTail };
}

/**
 * Looks ahead across at most `MAX_MULTILINE_TAG_LINES` / `MAX_MULTILINE_TAG_CHARS` non-fence lines
 * for a closing `-->` belonging to an unclosed `<!-- yulor-next` opener on `lines[startIdx]`.
 */
function findMultilineTagClose(
    lines: readonly string[],
    startIdx: number,
    initialTail: string,
): { closeLineIdx: number; closeCol: number; payload: string; hitEndWithinLimit: boolean } | null {
    let accumulated = initialTail;
    let chars = initialTail.length;
    const maxIdx = Math.min(lines.length - 1, startIdx + MAX_MULTILINE_TAG_LINES);
    for (let j = startIdx + 1; j <= maxIdx; j += 1) {
        const nextLine = lines[j];
        if (parseOpeningFence(nextLine)) {
            return null;
        }
        const closeCol = nextLine.indexOf('-->');
        if (closeCol >= 0) {
            const segment = nextLine.slice(0, closeCol);
            if (chars + segment.length + 1 > MAX_MULTILINE_TAG_CHARS) return null;
            const fullInner = `${accumulated}\n${segment}`;
            const colonIdx = fullInner.indexOf(':');
            const payload = colonIdx >= 0
                ? fullInner.slice(colonIdx + 1).replace(/\s+/g, ' ').trim()
                : '';
            return { closeLineIdx: j, closeCol, payload, hitEndWithinLimit: false };
        }
        chars += nextLine.length + 1;
        if (chars > MAX_MULTILINE_TAG_CHARS) {
            return null;
        }
        accumulated += `\n${nextLine}`;
    }
    return maxIdx === lines.length - 1
        ? { closeLineIdx: maxIdx, closeCol: -1, payload: '', hitEndWithinLimit: true }
        : null;
}

/**
 * Extracts the inline `<!-- yulor-next: ... -->` prediction when it appears at the end of
 * the final non-empty prose line (or a short wrapped multi-line tag at the end of prose)
 * outside fenced code blocks and inline code spans.
 */
export function extractInlineComposerPrediction(raw: string): string | null {
    if (!raw || !raw.includes('<!--')) return null;
    const normalized = raw.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');

    let inFence: { char: string; len: number } | null = null;
    const proseLines: Array<{ idx: number; text: string }> = [];
    let lastNonEmptyIdx = -1;
    let lastNonEmptyInFence = false;
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (inFence) {
            if (isClosingFence(line, inFence.char, inFence.len)) {
                inFence = null;
                if (line.trim()) { lastNonEmptyIdx = i; lastNonEmptyInFence = true; }
            } else if (line.trim()) {
                lastNonEmptyIdx = i;
                lastNonEmptyInFence = true;
            }
            continue;
        }
        const openFence = parseOpeningFence(line);
        if (openFence) {
            inFence = openFence;
            lastNonEmptyIdx = i;
            lastNonEmptyInFence = true;
            continue;
        }
        if (line.trim()) {
            lastNonEmptyIdx = i;
            lastNonEmptyInFence = false;
            proseLines.push({ idx: i, text: line });
        }
    }

    if (lastNonEmptyIdx < 0 || lastNonEmptyInFence || proseLines.length === 0) return null;
    const lastProse = proseLines[proseLines.length - 1];
    const singleScan = scanProseLine(lastProse.text, true, false);
    if (singleScan.trailingPrediction) return singleScan.trailingPrediction;

    // Also support short wrapped multi-line tags ending on the final non-empty line, e.g.:
    // `<!-- yulor-next:\n帮我验证\n-->`
    if (lastProse.text.includes('-->')) {
        const minOpenIdx = Math.max(0, lastNonEmptyIdx - MAX_MULTILINE_TAG_LINES);
        for (let k = proseLines.length - 2; k >= 0; k -= 1) {
            const candidate = proseLines[k];
            if (candidate.idx < minOpenIdx) break;
            if (!candidate.text.includes('<!--')) continue;
            const openScan = scanProseLine(candidate.text, false, false);
            if (!openScan.unclosedYulorNextTail) continue;
            const closed = findMultilineTagClose(lines, candidate.idx, openScan.unclosedYulorNextTail);
            if (closed && closed.closeCol >= 0 && closed.closeLineIdx === lastNonEmptyIdx) {
                const restAfter = lines[closed.closeLineIdx].slice(closed.closeCol + 3).trim();
                if (restAfter.length === 0 && closed.payload.length > 0 && closed.payload.length <= MAX_INLINE_PREDICTION_RAW_CHARS) {
                    return closed.payload;
                }
            }
        }
    }
    return null;
}

/**
 * Strips inline `<!-- yulor-next: ... -->` comments (including short wrapped multi-line tags)
 * outside fenced code blocks and inline code spans. When `streaming` is true, also hides
 * partial unclosed prefixes at the very end of the final prose line so raw tag syntax never
 * flashes while the model is streaming.
 */
export function stripInlineComposerPrediction(raw: string, options?: { streaming?: boolean }): string {
    if (!raw) return raw;
    const streaming = options?.streaming === true;
    if (!raw.includes('<!--') && !(streaming && /(?:(?:^|\n)[ \t]*<(?:!-?)?|<!-?)[ \t]*$/.test(raw))) {
        return raw;
    }

    const hadCRLF = raw.includes('\r\n');
    const normalized = raw.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');

    let inFence: { char: string; len: number } | null = null;
    let anyChanged = false;
    const outLines: string[] = [];

    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        if (inFence) {
            outLines.push(line);
            if (isClosingFence(line, inFence.char, inFence.len)) {
                inFence = null;
            }
            continue;
        }
        const openFence = parseOpeningFence(line);
        if (openFence) {
            inFence = openFence;
            outLines.push(line);
            continue;
        }
        const scanned = scanProseLine(line, i === lines.length - 1, streaming);
        if (scanned.changed) {
            anyChanged = true;
            if (scanned.cleanedLine.trim() !== '' || line.trim() === '') {
                outLines.push(scanned.cleanedLine);
            }
            if (scanned.unclosedYulorNextTail !== null && i < lines.length - 1) {
                const multiline = findMultilineTagClose(lines, i, scanned.unclosedYulorNextTail);
                if (multiline) {
                    if (multiline.closeCol >= 0) {
                        const afterClose = lines[multiline.closeLineIdx].slice(multiline.closeCol + 3);
                        if (afterClose.trim() !== '') {
                            const rescanned = scanProseLine(
                                afterClose.replace(/^[ \t]+/, ''),
                                multiline.closeLineIdx === lines.length - 1,
                                streaming,
                            );
                            if (rescanned.cleanedLine.trim() !== '') {
                                outLines.push(rescanned.cleanedLine);
                            }
                        }
                        i = multiline.closeLineIdx;
                    } else if (streaming && multiline.hitEndWithinLimit) {
                        // Still streaming continuation lines of a wrapped tag at EOF: suppress until closed.
                        i = multiline.closeLineIdx;
                    }
                }
            }
        } else {
            outLines.push(line);
        }
    }

    if (!anyChanged) return raw;

    // Trim trailing blank lines left behind by removing a trailing tag line.
    while (outLines.length > 0 && outLines[outLines.length - 1].trim() === '') {
        outLines.pop();
    }
    const joined = outLines.join('\n');
    return hadCRLF ? joined.replace(/\n/g, '\r\n') : joined;
}
