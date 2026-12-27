/**
 * What the user is likely to answer next, read from the last reply: an offer, a choice, a next step, a
 * plan, or work left unchecked. Rules only, on this device, with no request and no waiting. A reply
 * that calls for nothing in particular gets nothing.
 */
import type { SessionState } from '@/sync/sessionState';
import type { Message, ToolCallMessage } from '@/sync/typesMessage';

export type PredictionRule = 'offer' | 'choice' | 'next-step' | 'plan' | 'failed-tests' | 'test-edits' | 'wrap-up' | 'fix-cause' | 'share-report';
export interface ComposerPrediction {
    /** The reply it answers; dismissing it lasts until the next one. */
    turnId: string;
    text: string;
    rule: PredictionRule;
}

const CJK = /[㐀-鿿]/;
const LIMIT = { zh: 60, en: 110 };

/** Agreeing to these takes a sentence of one's own, never one key. */
const RISKY = /删除|删掉|清空|覆盖|强制推送|回滚生产|格式化磁盘|\b(?:delete|drop|wipe|erase|truncate|overwrite|purge|force[- ]push|rm -rf)\b/i;

export function canPredictComposerInput(input: { enabled: boolean; state: SessionState; canSend: boolean; busy: boolean }): boolean {
    return input.enabled && input.canSend && !input.busy && input.state === 'waiting';
}

/** Reads as spoken: no code, links, marks or list signs. */
function plain(text: string): string {
    return text
        .replace(/```[\s\S]*?(?:```|$)/g, '\n')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<\/?[a-z][^>\n]*>/gi, '')
        .replace(/[*_`]{1,3}(?=\S)|(?<=\S)[*_`]{1,3}/g, (mark) => (mark === '_' ? mark : ''))
        .replace(/\r/g, '');
}

const tidy = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/[\s。．.！!？?；;：:，,、]+$/, '');

/** Cut at a clause when the whole is too long for one line of thought; null when no clause fits. */
function fit(text: string, zh: boolean): string | null {
    const limit = zh ? LIMIT.zh : LIMIT.en;
    const whole = tidy(text);
    if (whole.length <= limit) return whole || null;
    const clause = tidy(whole.split(zh ? /[，；。]/ : /[;.]\s|,\s/)[0]);
    return clause.length > 3 && clause.length <= limit ? clause : null;
}

const swapZh = (text: string) => text.replace(/[你您我]/g, (who) => (who === '我' ? '你' : '我'));
const swapEn = (text: string) => text.replace(/\b(your|you|my|me|I)\b/g, (who) => ({ your: 'my', you: 'me', my: 'your', me: 'you', I: 'you' })[who]!);

interface ListItem { label: string; recommended: boolean; mark: string }
function listItems(text: string): ListItem[] {
    return text.split('\n').flatMap((line) => {
        const match = /^\s*(?:#{1,4}\s*)?(?:([-•])|(?:方案|选项|Option)?\s*(\d{1,2}|[A-Da-d])\s*[.、:：)）])\s*(?:\[[ x]\]\s*)?(.+)$/i.exec(line);
        if (!match) return [];
        const recommended = /推荐|建议选|recommended/i.test(match[3]);
        const label = match[3].replace(/[（(](?:推荐|recommended)[）)]/gi, '').split(/：|:\s|\s[—–-]\s|——/)[0];
        return tidy(label) ? [{ label: tidy(label), recommended, mark: match[2] ?? '' }] : [];
    });
}

function offer(text: string, zh: boolean): string | null {
    // Only what the reply closes on: a question further up has usually been answered below it.
    const tail = text.trim().split('\n').filter((line) => line.trim()).slice(-3).join('\n').slice(-420);
    const sentences = tail.split(/(?<=[。！？?!\n])/).map((part) => part.trim()).filter(Boolean).reverse();
    for (const sentence of sentences) {
        if (zh) {
            const found = /(?:要不要|需不需要|是否需要|是否要|需要|想要|要)\s*我\s*(.+?)(?:吗|么|呢)?[？?]/.exec(sentence)
                ?? /(?:如果|如)(?:你)?(?:需要|愿意|想要?|同意|觉得可以|没问题)(?:的话)?[，,]?\s*我(?:可以|就|来|会|也可以)+\s*(.+?)[。！!]?$/.exec(sentence);
            if (found) {
                const [first] = found[1].split(/[，,]?\s*(?:还是|或者)\s*/);
                const action = fit(swapZh(first.replace(/^(?:可以|直接|现在)+/, '')), true);
                if (RISKY.test(first)) return null;
                return action ? `好，${action}` : '好，就按你说的做';
            }
            if (/(?:可以|是否|能|要)?(?:现在)?(?:开始|继续|动手|执行)(?:吗|么)[？?]|(?:你)?(?:确认|同意|点头)(?:后|之后|了)[，,]?\s*我(?:就|再)?(?:开始|继续|动手|执行)/.test(sentence)) return '可以，开始吧';
        } else {
            const found = /\b(?:would you like me to|do you want me to|want me to|shall I|should I|if you(?:'d| would)? (?:like|want|prefer),? I (?:can|could|will)|let me know if you(?:'d| would)? (?:like|want) me to|happy to)\s+(.+?)(?:\?|\.?$)/i.exec(sentence);
            if (found) {
                const [first] = found[1].split(/,?\s+or\s+/i);
                if (RISKY.test(first)) return null;
                const action = fit(swapEn(first.replace(/,?\s*(?:if you(?:'d| would)? (?:like|want)|next|now)$/i, '')), false);
                return action ? `Yes, please ${action}` : 'Yes, please go ahead';
            }
            if (/\b(?:ready to (?:proceed|start|continue)|ok(?:ay)? to (?:proceed|start|continue)|can I (?:proceed|start|continue))\b.*\?/i.test(sentence)) return 'Yes, go ahead';
        }
    }
    return null;
}

function choice(text: string, zh: boolean): string | null {
    const asks = zh
        ? /(?:你(?:更)?(?:倾向|想选|选|希望|觉得)|选哪|哪(?:个|种|一种|一个|条)(?:方案|方式|更|好|合适)?|请选择|你来定|你拍板)[^\n]{0,40}[？?。]?\s*$/
        : /\b(?:which (?:one|option|approach|of these|would|do)|what would you prefer|your call|pick one|let me know which)\b[^\n]{0,80}[?.]?\s*$/i;
    if (!asks.test(text.trim())) return null;
    const options = listItems(text);
    if (options.length < 2) return null;
    const pick = options.find((item) => item.recommended);
    if (!pick || RISKY.test(pick.label)) return pick ? null : zh ? '按你推荐的方案来，并说明理由' : 'Go with the one you recommend, and say why';
    const label = fit(pick.label, zh);
    if (!label) return null;
    const mark = pick.mark ? (zh ? `方案 ${pick.mark.toUpperCase()}：` : `option ${pick.mark.toUpperCase()}: `) : '';
    return zh ? `选${mark || '：'}${label}` : `Go with ${mark}${label}`;
}

function nextStep(text: string, zh: boolean): string | null {
    const heading = zh
        ? /^\s*(?:#{1,4}\s*)?(?:建议的?)?(?:下一步|后续(?:步骤|工作|建议|计划)?|接下来|待办|剩余(?:工作|事项)?)(?:建议|计划|可以|可做|事项)?[^\n]{0,12}[：:]?\s*$/m
        : /^\s*(?:#{1,4}\s*)?(?:suggested |recommended |possible )?(?:next steps?|follow[- ]?ups?|remaining(?: work)?|to ?dos?|what's next)\b[^\n]{0,20}:?\s*$/im;
    const found = heading.exec(text);
    if (!found) return null;
    const first = listItems(text.slice(found.index + found[0].length))[0];
    if (!first || RISKY.test(first.label)) return null;
    const label = fit(first.label, zh);
    return label ? (zh ? `继续下一步：${label}` : `Go ahead with the next step: ${label}`) : null;
}

const EDIT_TOOL = /^(?:edit|multiedit|write|notebookedit|apply_?patch|codexpatch|geminipatch|patch|str_replace.*|create_file|write_file|replace)$/i;
const TEST_COMMAND = /\b(?:vitest|jest|pytest|playwright test|mocha|rspec|phpunit|(?:pnpm|npm|yarn|bun)(?: run| --\S+ \S+)* test\S*|cargo test|go test|gradlew? test|mvn test|swift test|xcodebuild test|tsc --noEmit)\b/i;

function toolSignals(tools: ToolCallMessage[]) {
    let edited = false;
    let tests: 'none' | 'passed' | 'failed' = 'none';
    // Oldest first, so an edit after the last test run counts as unchecked again.
    const walk = (list: readonly Message[]) => {
        for (const message of list) {
            if (message.kind !== 'tool-call') continue;
            const { name, input, state } = message.tool;
            if (EDIT_TOOL.test(name) && state === 'completed') { edited = true; tests = 'none'; }
            const raw = input?.command ?? input?.cmd;
            const command = Array.isArray(raw) ? raw.join(' ') : typeof raw === 'string' ? raw : '';
            if (TEST_COMMAND.test(command)) tests = state === 'error' ? 'failed' : 'passed';
            walk(message.children ?? []);
        }
    };
    walk(tools);
    return { edited, tests: tests as 'none' | 'passed' | 'failed' };
}

function isPlan(text: string, zh: boolean): boolean {
    const titled = zh ? /(?:^|\n)\s*(?:#{1,4}\s*)?[^\n。]{0,16}(?:实施|执行|实现|改造|迁移|开发)?(?:方案|计划|步骤)[^\n。]{0,10}[：:]?\s*(?:\n|$)/ : /(?:^|\n)\s*(?:#{1,4}\s*)?[^\n.]{0,24}\b(?:plan|approach|steps)\b[^\n.]{0,16}:?\s*(?:\n|$)/i;
    return titled.test(text) && listItems(text).length >= 2;
}

/** The likely next message for the turn the session has just finished, or null. */
export function predictComposerInput(messages: readonly Message[]): ComposerPrediction | null {
    if (messages.length === 0) return null;
    const newestFirst = messages[0].createdAt >= messages[messages.length - 1].createdAt ? messages : [...messages].reverse();
    const turn: Message[] = [];
    let asked: string | null = null;
    for (const message of newestFirst) {
        if (message.kind === 'user-text') { asked = message.displayText ?? message.text; break; }
        if (message.kind === 'agent-event' || (message.kind === 'agent-text' && (message.isThinking || !message.text.trim()))) continue;
        turn.push(message);
    }
    const reply = turn[0];
    if (!reply || reply.kind !== 'agent-text') return null;
    const tools = turn.filter((message): message is ToolCallMessage => message.kind === 'tool-call').reverse();
    if (tools.some(({ tool }) => tool.state === 'running' || tool.permission?.status === 'pending')) return null;

    const text = plain(reply.text);
    // Offers and lists are answered in the reply's own words; the rest in the user's language when it is Chinese.
    const replyZh = CJK.test(text);
    const zh = replyZh || Boolean(asked && CJK.test(asked));
    const answer = (rule: PredictionRule, value: string): ComposerPrediction => ({ turnId: reply.id, text: value, rule });

    const chosen = choice(text, replyZh);
    if (chosen) return answer('choice', chosen);
    const offered = offer(text, replyZh);
    if (offered) return answer('offer', offered);
    const { edited, tests } = toolSignals(tools);
    if (tests === 'failed') return answer('failed-tests', zh ? '修复失败的测试，然后重新跑一遍' : 'Fix the failing tests, then run them again');
    const step = nextStep(text, replyZh);
    if (step) return answer('next-step', step);
    if (edited) {
        return tests === 'passed'
            ? answer('wrap-up', zh ? '总结这次改动，并写一条提交说明' : 'Summarize these changes and draft a commit message')
            : answer('test-edits', zh ? '跑一下相关测试，确认没有引入回归' : 'Run the related tests to check for regressions');
    }
    if (/根因|根本原因|原因是|问题出在|\broot cause\b|\bcaused by\b|\bthe (?:bug|issue|problem) is\b/i.test(text)) return answer('fix-cause', zh ? '按这个根因修复，并补一个回归测试' : 'Fix this root cause and add a regression test');
    if (isPlan(text, replyZh)) return answer('plan', zh ? '方案可以，按这个开始实现' : 'The plan looks good, go ahead and implement it');
    if (text.length > (replyZh ? 300 : 700) && (reply.text.match(/^#{1,4}\s/gm)?.length ?? 0) >= 2 && /报告|总结|复盘|分析|调研|对比|\b(?:report|summary|analysis|findings|comparison|review)\b/i.test(text)) {
        return answer('share-report', zh ? '把结论整理成一段可以直接转发的摘要' : 'Turn the conclusions into a short summary I can share');
    }
    return null;
}

/** An agreement word at the front; people often start with what comes after it. */
const LEAD = /^(?:好，|可以，|Yes, please |Yes, )/;

/**
 * What is still to come after the words already typed, or null when they go another way. Typing may
 * start at the beginning or after the agreement word, in any case.
 */
export function continuePrediction(prediction: string | null | undefined, typed: string): string | null {
    if (!prediction) return null;
    if (!typed) return prediction;
    for (const line of [prediction, prediction.replace(LEAD, '')]) {
        if (line.length > typed.length && line.toLowerCase().startsWith(typed.toLowerCase())) return line.slice(typed.length);
    }
    return null;
}

/** What a key does to the prediction on screen. An open menu, a modifier or other words leave the key alone. */
export function resolvePredictionKey(
    event: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean },
    input: { prediction: string; text: string; selection: { start: number; end: number }; menuOpen: boolean },
): 'accept' | 'dismiss' | null {
    if (input.menuOpen || event.shiftKey || event.ctrlKey || event.metaKey) return null;
    if (continuePrediction(input.prediction, input.text) === null) return null;
    if (event.key === 'Escape') return 'dismiss';
    if (event.key === 'Tab') return 'accept';
    const atEnd = input.selection.start === input.selection.end && input.selection.end === input.text.length;
    return event.key === 'ArrowRight' && atEnd ? 'accept' : null;
}
