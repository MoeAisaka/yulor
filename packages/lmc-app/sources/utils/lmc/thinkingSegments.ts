import type { Message, ToolCall } from '@/sync/typesMessage';

/** Tool names engines use to report their reasoning instead of an action. */
const THINKING_TOOLS = new Set(['codexreasoning', 'geminireasoning', 'thinking', 'think']);

/** A reasoning call the user has to answer, or has turned down: it needs its permission footer, not a thinking card. */
export function isThinkingPermission(tool: ToolCall): boolean {
    return THINKING_TOOLS.has(tool.name.toLowerCase()) && !!tool.permission && tool.permission.status !== 'approved';
}

/** Reasoning in any of its shapes: streamed thinking text, or a reasoning tool call nobody has to decide on. */
export function isThinkingMessage(message: Message): boolean {
    if (message.kind === 'agent-text') return message.isThinking === true;
    return message.kind === 'tool-call' && !!message.tool && THINKING_TOOLS.has(message.tool.name.toLowerCase()) && !isThinkingPermission(message.tool);
}

// A message is replaced, never edited, so its text is worked out once: a reply
// streaming in at the tail leaves the history alone.
const textByMessage = new WeakMap<Message, string>();

/** The thought itself, or '' when the message carries nothing to read. */
export function thinkingText(message: Message): string {
    let text = textByMessage.get(message);
    if (text === undefined) {
        text = extractThinkingText(message);
        textByMessage.set(message, text);
    }
    return text;
}

function extractThinkingText(message: Message): string {
    // The reducer stores streamed thinking wrapped in one pair of asterisks.
    if (message.kind === 'agent-text') return message.text.trim().replace(/^\*([\s\S]*)\*$/, '$1').trim();
    if (message.kind !== 'tool-call') return '';
    const { name, input, result } = message.tool;
    for (const value of [result?.content, result?.text, name === 'CodexReasoning' ? input?.title : null]) {
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
}

/** The readable lines of a thought: no code blocks, no markdown marks, nothing that is only punctuation. */
function readableLines(segment: string): string[] {
    const lines: string[] = [];
    let fenced = false;
    for (const line of segment.split('\n')) {
        if (/^\s*(```|~~~)/.test(line)) {
            fenced = !fenced;
            continue;
        }
        if (fenced) continue;
        const clean = line
            .replace(/^\s*(?:(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/, '')
            .replace(/\*\*|__|`/g, '')
            .replace(/\s+/g, ' ')
            .trim();
        if (/[\p{L}\p{N}]/u.test(clean)) lines.push(clean);
    }
    return lines;
}

/**
 * The opening line of the newest thought, whole. The row's own ellipsis
 * shortens it, so it never starts or ends inside a word, and it holds still
 * while the thought is still being written.
 */
export function thinkingPreview(segments: readonly string[]): string {
    for (let i = segments.length - 1; i >= 0; i--) {
        const [first] = readableLines(segments[i]);
        if (first) return first;
    }
    return '';
}

const KANA = /[\u3040-\u30ff]/;
const hanCount = (line: string) => line.match(/\p{Script=Han}/gu)?.length ?? 0;
/** An ordinary word, unlike a path, an identifier or an acronym, which Chinese prose carries as they are. */
const PLAIN_WORD = /^\p{L}?\p{Ll}+(?:'\p{Ll}+)?$/u;
/** Product names look like ordinary words, yet open Chinese sentences all the time. */
const PRODUCT_NAME = /^(?:react|expo|vitest|docker|chrome|safari|claude|codex|gemini|python|node|prisma|redis|nginx|git|npm|pnpm|webpack|vite|electron|android|windows|linux)$/i;
/** Words that hold an English sentence together and have no business in a Chinese one. */
const ENGLISH_GLUE = /^(?:the|is|are|was|were|of|and|that|should|would|could|will|must|with|means?|sa(?:id|ys?)|ask(?:s|ed)?|wants?|needs?)$/i;
const QUOTED = /「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"]*"/g;
const WORD_BREAK = /[\s\p{Script=Han},.;:!?"()，。；：！？、“”‘’「」『』（）《》【】]+/u;
const CLAUSE_BREAK = /[，。；！？,;!?]+|\.(?=\s|$)/;

/** The ordinary words standing before any Chinese in a clause: the sign of a sentence in another language. */
function leadingWords(clause: string): number {
    const at = clause.search(/\p{Script=Han}/u);
    return (at < 0 ? clause : clause.slice(0, at)).split(WORD_BREAK).filter((token) => PLAIN_WORD.test(token) && !PRODUCT_NAME.test(token)).length;
}

/**
 * Prose written in Chinese, not another language quoting a few characters of it.
 * Strict on purpose: a line turned away is only replaced by a plain status, while
 * one let through wrongly puts foreign text on a Chinese screen.
 */
function isChineseProse(line: string): boolean {
    if (hanCount(line) < 4 || KANA.test(line)) return false;
    // What is quoted says nothing about the sentence around it.
    const own = line.replace(QUOTED, ' ');
    const han = hanCount(own);
    if (han < 2) return false;
    // One stray word may continue a list, so only the opening clause is held to none.
    if (own.split(CLAUSE_BREAK).filter((clause) => clause.trim()).some((clause, index) => leadingWords(clause) > (index === 0 ? 0 : 1))) return false;
    let words = 0;
    let run = 0;
    for (const token of own.split(WORD_BREAK).filter(Boolean)) {
        if (ENGLISH_GLUE.test(token)) return false;
        run = PLAIN_WORD.test(token) ? run + 1 : 0;
        if (run > 0) words++;
        if (run >= 3) return false;
    }
    return words <= han / 2;
}

type Phase = 'inspect' | 'diagnose' | 'plan' | 'edit' | 'verify' | 'reply';

const PHASE_WORDS: [Phase, RegExp][] = [
    ['diagnose', /\b(?:why|root cause|bugs?|fail(?:s|ed|ure|ures|ing)?|errors?|crash\w*|broken|debug\w*|diagnos\w*|investigat\w*|stack trace)\b|原因|根因|报错|失败|异常|排查|定位/gi],
    ['verify', /\b(?:verif\w*|validat\w*|tests?|testing|tested|review\w*|lint\w*|typecheck\w*|tsc|vitest|double-check\w*|regressions?|confirm\w*)\b|验证|测试|复核|核对|审查|确认/gi],
    ['edit', /\b(?:implement\w*|edit\w*|writ(?:e|ing)|add(?:ing)?|updat\w*|fix(?:es|ing)?|refactor\w*|replac\w*|patch\w*|modif\w*|chang(?:e|es|ing)|remov\w*|renam\w*)\b|修改|实现|新增|修复|重构|改动/gi],
    ['plan', /\b(?:plan\w*|design\w*|approach\w*|consider\w*|options?|strateg\w*|decid\w*|trade-?offs?|architect\w*|alternativ\w*|next steps?)\b|方案|计划|设计|考虑|取舍|思路/gi],
    ['inspect', /\b(?:read(?:ing)?|look(?:ing)?|check(?:ing)?|inspect\w*|search\w*|grep\w*|open(?:ing)?|examin\w*|explor\w*|find(?:ing)?|scan\w*|understand\w*)\b|查看|读取|检查|搜索|阅读|浏览/gi],
    ['reply', /\b(?:summar\w*|respond\w*|response|repl(?:y|ies|ying)|answer\w*|report(?:ing)?|explain\w*|final message)\b|总结|汇报|回复|答复|回答/gi],
];

/** The kind of work a passage talks about most; the earliest mention settles a tie. */
function phaseOf(text: string): Phase | null {
    let best: { phase: Phase; hits: number; at: number } | null = null;
    for (const [phase, words] of PHASE_WORDS) {
        const hits = [...text.matchAll(words)];
        if (hits.length === 0) continue;
        const at = hits[0].index ?? 0;
        if (!best || hits.length > best.hits || (hits.length === best.hits && at < best.at)) best = { phase, hits: hits.length, at };
    }
    return best?.phase ?? null;
}

/** [while thinking, afterwards]. Afterwards speaks of the thinking only, never of work it may not have led to. */
type Wording = Record<Phase | 'other', [string, string]>;
const HANS: Wording = {
    inspect: ['正在查阅相关内容', '已看过相关内容'],
    diagnose: ['正在分析问题原因', '已梳理问题原因'],
    plan: ['正在梳理思路与方案', '已理清思路与方案'],
    edit: ['正在推敲具体改动', '已理清具体改动'],
    verify: ['正在核对关键细节', '已梳理核对要点'],
    reply: ['正在组织答复内容', '已整理答复要点'],
    other: ['正在思考', '已完成思考'],
};
const HANT: Wording = {
    inspect: ['正在查閱相關內容', '已看過相關內容'],
    diagnose: ['正在分析問題原因', '已梳理問題原因'],
    plan: ['正在梳理思路與方案', '已理清思路與方案'],
    edit: ['正在推敲具體改動', '已理清具體改動'],
    verify: ['正在核對關鍵細節', '已梳理核對要點'],
    reply: ['正在組織答覆內容', '已整理答覆要點'],
    other: ['正在思考', '已完成思考'],
};
const ENGLISH: Wording = {
    inspect: ['Looking through the details', 'Looked through the details'],
    diagnose: ['Working out the cause', 'Thought through the cause'],
    plan: ['Weighing the approach', 'Settled on an approach'],
    edit: ['Working out the changes', 'Thought through the changes'],
    verify: ['Going over the checks', 'Thought through the checks'],
    reply: ['Putting the reply together', 'Outlined the reply'],
    other: ['Thinking', 'Finished thinking'],
};

/**
 * The folded card's one line. A thought in the reader's own language speaks for
 * itself; any other is named by what it is about, so a Chinese interface never
 * shows scraps of English reasoning.
 */
export function thinkingCollapsedStatus(
    segments: readonly string[],
    { active, isZh, traditional = false }: { active: boolean; isZh: boolean; traditional?: boolean },
): string {
    let lines: string[] = [];
    for (let i = segments.length - 1; i >= 0 && lines.length === 0; i--) lines = readableLines(segments[i]);
    if (isZh) {
        const chinese = lines.find(isChineseProse);
        if (chinese) return chinese;
    } else if (lines[0] && (hanCount(lines[0]) === 0 || KANA.test(lines[0]))) {
        return lines[0];
    }
    // The newest passage says what is being thought about now; the whole thought is the fallback.
    const phase = phaseOf(lines[lines.length - 1] ?? '') ?? phaseOf(lines.join('\n')) ?? 'other';
    return (isZh ? (traditional ? HANT : HANS) : ENGLISH)[phase][active ? 0 : 1];
}
