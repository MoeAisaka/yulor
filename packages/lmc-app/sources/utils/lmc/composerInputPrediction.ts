/**
 * What the user is likely to answer next, read from the last reply: an offer, a choice, a next step, a
 * plan, or work left unchecked. Local rules run synchronously on this device with zero latency; when the
 * server also advertises an opt-in fast LLM predictor, `useComposerPrediction` fills unmatched turns
 * asynchronously while keeping local rules as the instant baseline and never swapping visible text.
 */
import { extractInlineComposerPrediction, stripInlineComposerPrediction } from 'lmc-wire';
import type { SessionState } from '@/sync/sessionState';
import type { Message, ToolCallMessage } from '@/sync/typesMessage';

export type PredictionRule =
    | 'inline'
    | 'offer'
    | 'choice'
    | 'next-step'
    | 'plan'
    | 'failed-tests'
    | 'test-edits'
    | 'wrap-up'
    | 'fix-cause'
    | 'share-report'
    | 'verify-deploy'
    | 'llm';

export interface ComposerPrediction {
    /** The reply it answers; dismissing it lasts until the next one. */
    turnId: string;
    text: string;
    rule: PredictionRule;
}

export interface ComposerPredictionContext {
    turnId: string;
    turns: Array<{ role: 'user' | 'assistant'; text: string }>;
    toolSummary: { edited: boolean; tests: 'none' | 'passed' | 'failed' };
    language: 'zh' | 'en';
}

const CJK = /[㐀-鿿]/;
const LIMIT = { zh: 60, en: 110 };
const MAX_PLAIN_INPUT_CHARS = 12_000;
const MAX_COMMAND_CHARS = 4_000;
const BASE64_LINE_RE = /^[A-Za-z0-9+/=]{1,128}$/;

/**
 * Agreeing to destructive, irreversible, or production-release actions takes a sentence of one's own,
 * never one key. Benign phrases (覆盖率 / 测试覆盖, 最强推理, already-shipped 已上线) are excluded.
 */
const RISKY = /删除|删掉|删了|删库|清库|清空|清除|清理掉|(?<!测试|代码|分支|行|语句)覆盖(?!率|范围|度|面|情况)|(?<!最)强(?:制)?推(?:送)?(?!理)|合并到\s*(?:main|master)\s*并推|回滚(?:生产|线上|正式|到上|版本)|格式化(?:一下)?磁盘|移除[^\n。]{0,12}(?:表|库|数据|文件|目录|容器|镜像|分支|配置|服务)|重置(?:生产|线上|正式|数据)?库|销毁|卸载|(?<!已|已经|刚)(?:上线|发版|发布(?:到|版本|上线|正式|生产)?)(?!前请|完成|完毕|成功|了)|部署[^\n。]{0,12}到(?:生产|正式|线上)|推(?:送|到)(?:生产|正式|线上)|\b(?:delet(?:e|ing|ed)|drop(?:ping)?|wip(?:e|ing)|eras(?:e|ing)|truncat(?:e|ing)|overwrit(?:e|ing)|purg(?:e|ing)|destroy(?:ing)?|uninstall(?:ing)?|force[- ]push|git\s+push\s+(?:-f|--force)\b|git\s+reset\s+--hard\b|rm\s+-[a-z]*r[a-z]*\b|remove\s+[^\n.]{0,24}\b(?:tables?|db|database|files?|dirs?|directories|containers?|images?|data|records?)\b|reset\s+[^\n.]{0,20}\b(?:db|database)\b|roll\s*back\s+[^\n.]{0,20}\b(?:prod\w*|release|deployment|previous)\b|deploy\s+[^\n.]{0,20}\bto\s+prod\w*\b|publish\s+(?:the\s+)?release\b)\b/i;

const INLINE_PAYLOAD_RISKY = /(?:合并到|推送到?|部署(?:上去|到|吧|$)|发布(?:到|版本|吧|$)|上线|发版|付款|支付|转账|扣款|发给(?:客户|外部|全员|所有人)|群发|\b(?:git\s+push|merge\s+(?:into|to)\s+\S+|deploy|publish|nuke|pay|wire\s+money|send\s+(?:it\s+)?to\s+(?:the\s+)?(?:client|customer|everyone|all))\b)/i;

const ASSISTANT_VOICE = /^(?:(?:好的|没问题|当然|明白)[，,]?\s*我(?:来|马上|立刻|现在|可以|先)(?:继续|再|直接)?(?:帮你|为您|给你|处理|继续)|我可以(?:继续|先|直接|马上|再)?(?:帮你|为您|给你|提供)|需要我[^？?]{0,30}吗|要不要我|是否需要我|如果您?(?:还有|需要)|请问(?:您|你)?还有|Sure,\s*I(?:'ll| can| will)|Would you like me to|Do you want me to|Shall I\b|I(?:'ll| will| can)(?: now| go ahead and)? (?:help|add|update|fix|run|continue|start|create|implement|make)\b|Here(?:'s| is)|As an AI\b|Let me know if you)/i;

const PLACEHOLDER_OR_HTML = /(?:one short likely next message|user's first-person voice|yulor-next|<\/?[a-z][a-z0-9-]*[\s/>])/i;

function sanitizeInlinePrediction(raw: string | null | undefined, zh: boolean): string | null {
    if (typeof raw !== 'string') return null;
    const bounded = raw.length > 300 ? raw.slice(0, 300) : raw;
    const firstLine = bounded.replace(/\r/g, '').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
    const cleaned = firstLine
        .replace(/^["'“”‘’「」『』`]+|["'“”‘’「」『』`]+$/g, '')
        .replace(/^(?:[-•*]|\d{1,2}[.、)）])\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/[\s。．.！!；;：:，,、]+$/, '');
    if (cleaned.length < 2) return null;
    if (cleaned.length > (zh ? 64 : 120)) return null;
    if (PLACEHOLDER_OR_HTML.test(cleaned)) return null;
    if (RISKY.test(cleaned) || INLINE_PAYLOAD_RISKY.test(cleaned)) return null;
    if (ASSISTANT_VOICE.test(cleaned)) return null;
    return cleaned;
}

/**
 * Mobile Space-to-accept applies on phone-width native layouts and touch phone web/PWA viewports
 * (coarse pointer), keeping desktop windows and Mac Catalyst strictly on Tab / Right / click.
 */
export function shouldAcceptPredictionOnEmptySpace(input: {
    platformOS: string;
    runningOnMac: boolean;
    screenWidth: number;
    hasCoarsePointer?: boolean;
}): boolean {
    if (input.runningOnMac || input.screenWidth > 768) return false;
    if (input.platformOS !== 'web') return input.screenWidth <= 700;
    return Boolean(input.hasCoarsePointer);
}

export function canPredictComposerInput(input: { enabled: boolean; state: SessionState; canSend: boolean; busy: boolean }): boolean {
    return input.enabled && input.canSend && !input.busy && input.state === 'waiting';
}

/** True when the closing section of a reply proposes or asks about a risky/destructive action. */
export function hasRiskyClosing(text: string): boolean {
    const tail = text.trim().split('\n').filter((line) => line.trim()).slice(-5).join('\n').slice(-600);
    return RISKY.test(tail);
}

/** Linear-time fence stripping: avoids regex backtracking on pathological inputs. */
function stripFencedCodeBlocks(text: string): string {
    if (!text.includes('```')) return text;
    const parts = text.split('```');
    const out: string[] = [];
    for (let i = 0; i < parts.length; i += 2) {
        out.push(parts[i]);
    }
    return out.join('\n');
}

/** Linear-time PEM private-key scrubber run on bounded text before context slicing. */
function stripPemLinear(raw: string): string {
    const bounded = raw.length > MAX_PLAIN_INPUT_CHARS ? raw.slice(-MAX_PLAIN_INPUT_CHARS) : raw;
    if (!bounded.includes('PRIVATE KEY-----')) return bounded;

    let out = '';
    let pos = 0;
    while (pos < bounded.length) {
        const beginIdx = bounded.indexOf('-----BEGIN ', pos);
        if (beginIdx < 0) {
            out += bounded.slice(pos);
            break;
        }
        const beginLineEnd = bounded.indexOf('\n', beginIdx);
        const headerEnd = beginLineEnd < 0 ? bounded.length : beginLineEnd;
        const headerLine = bounded.slice(beginIdx, headerEnd);
        if (!/^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----\r?$/.test(headerLine)) {
            out += bounded.slice(pos, beginIdx + 11);
            pos = beginIdx + 11;
            continue;
        }
        out += bounded.slice(pos, beginIdx) + '[REDACTED_KEY]';
        const endMarkerIdx = bounded.indexOf('-----END ', headerEnd);
        if (endMarkerIdx < 0) {
            pos = bounded.length;
            break;
        }
        const endLineEnd = bounded.indexOf('\n', endMarkerIdx);
        const footerEnd = endLineEnd < 0 ? bounded.length : endLineEnd;
        const footerLine = bounded.slice(endMarkerIdx, footerEnd);
        pos = /^-----END [A-Z0-9 ]*PRIVATE KEY-----\r?$/.test(footerLine) ? footerEnd : bounded.length;
    }

    if (!out.includes('-----END ')) return out;
    const lines = out.split('\n');
    const redacted = new Array<boolean>(lines.length).fill(false);
    for (let i = 0; i < lines.length; i += 1) {
        if (!/^-----END [A-Z0-9 ]*PRIVATE KEY-----$/.test(lines[i].trim())) continue;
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
            if (rebuilt[rebuilt.length - 1] !== '[REDACTED_KEY]') rebuilt.push('[REDACTED_KEY]');
        } else {
            rebuilt.push(lines[i]);
        }
    }
    return rebuilt.join('\n');
}

/** Reads as spoken: no code, links, marks or list signs. Bounded and linear-time on any input. */
function plain(text: string): string {
    const bounded = text.length > MAX_PLAIN_INPUT_CHARS ? text.slice(-MAX_PLAIN_INPUT_CHARS) : text;
    return stripFencedCodeBlocks(bounded)
        .replace(/!?\[([^\]\[\n]{0,200})\]\([^)\n]{0,500}\)/g, '$1')
        .replace(/<\/?[a-z][^><\n]{0,200}>/gi, '')
        .replace(/\*{1,3}|`{1,3}|_{2,3}/g, '')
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

const ZH_TRAILING_POLITE_CUE = /(?:[，,]\s*(?:说一声|告诉我(?:一声)?|随时说|随时告诉我|回我(?:一声)?|确认(?:一下)?|点头)?(?:即可|就好|就行|吧))+$/;
const ZH_NON_ACTION_HEAD = /^(?:紧|行|算|钱|票|多|少|太|很|更|最|什么|啥)/;
const ZH_OPEN_INTERROGATIVE = /什么|啥|哪些|哪个|哪里|哪儿|怎么|如何|多少|几个|几点/;
const ZH_DECLARATIVE_CONDITION = /取决于|依赖|看(?:你|您)|由[^\n。]{0,6}决定|视[^\n。]{0,6}而定/;
const EN_OPEN_INTERROGATIVE = /\b(?:what|which|where|when|why|how|anything else|something else)\b/i;

function cleanZhOfferAction(raw: string): string {
    return raw
        .replace(ZH_TRAILING_POLITE_CUE, '')
        .replace(/^(?:可以|直接|现在|立刻|马上|顺手){1,3}/, '')
        .trim();
}

function offer(text: string, zh: boolean): string | null {
    // Only what the reply closes on: a question further up has usually been answered below it.
    const tail = text.trim().split('\n').filter((line) => line.trim()).slice(-4).join('\n').slice(-520);
    // Any destructive or production-release proposal anywhere in the closing tail suppresses one-key consent.
    const tailRisky = RISKY.test(tail);
    const sentences = tail.split(/(?<=[。！？?!\n])/).map((part) => part.trim()).filter(Boolean).reverse();
    for (const sentence of sentences) {
        if (zh) {
            const explicit = /(?:要不要|需不需要|是否需要|是否要|需要|想要|要|可以|能否)\s*我\s*(.+?)(?:吗|么|呢)?[？?]/.exec(sentence)
                ?? /(?:如果|如|若)(?:你|您)?(?:需要|愿意|想要?|同意|觉得可以|没问题|方便)(?:的话)?[，,]?\s*我(?:也可以|可以|现在|直接|立刻|马上|顺手|就|来|会){1,4}\s*(.+?)(?:[，,]\s*(?:说一声|告诉我(?:一声)?|随时说|随时告诉我|回我(?:一声)?|确认(?:一下)?|点头)?(?:即可|就好|就行|吧))?[。！!]?$/.exec(sentence)
                ?? /(?:有?需要|想看|要继续|确认没问题|方向没问题)(?:的话)?[，,]?\s*我(?:也可以|可以|现在|直接|立刻|马上|顺手|就|来|会){1,4}\s*(.+?)(?:[，,]\s*(?:说一声|告诉我(?:一声)?|随时说|随时告诉我|回我(?:一声)?|确认(?:一下)?|点头)?(?:即可|就好|就行|吧))?[。！!]?$/.exec(sentence);
            if (explicit) {
                const [first] = explicit[1].split(/[，,]?\s*(?:还是|或者)\s*/);
                if (tailRisky || RISKY.test(first) || ZH_OPEN_INTERROGATIVE.test(sentence)) return null;
                const action = fit(swapZh(cleanZhOfferAction(first)), true);
                return action ? `好，${action}` : '好，就按你说的做';
            }
            const subjectless = /(?:要不要|需不需要|是否需要|是否要)\s*(.+?)(?:吗|么|呢)?[？?]/.exec(sentence);
            if (subjectless) {
                const [first] = subjectless[1].split(/[，,]?\s*(?:还是|或者)\s*/);
                const stripped = cleanZhOfferAction(first);
                if (
                    stripped.length >= 3
                    && !ZH_NON_ACTION_HEAD.test(stripped)
                    && !ZH_OPEN_INTERROGATIVE.test(sentence)
                    && !ZH_DECLARATIVE_CONDITION.test(sentence)
                ) {
                    if (tailRisky || RISKY.test(first)) return null;
                    const action = fit(swapZh(stripped), true);
                    return action ? `好，${action}` : '好，就按你说的做';
                }
            }
            if (/(?:可以|是否|能|要)?(?:现在)?(?:开始|继续|动手|执行|推进|落地)(?:吗|么)[？?]|(?:你|您)?(?:确认|同意|拍板|点头)(?:后|之后|了|没问题(?:后)?)?[，,]?\s*我(?:就|再|立刻|马上)?(?:开始|继续|动手|执行|推进|落地|处理)/.test(sentence)) {
                if (tailRisky) return null;
                return '可以，开始吧';
            }
        } else {
            const found = /\b(?:would you like me to|do you want me to|want me to|shall I|should I|if you(?:'d| would)? (?:like|want|prefer),? I (?:can|could|will)|if that looks good,? I (?:can|could|will)|let me know if you(?:'d| would)? (?:like|want) me to|happy to)\s+(.+?)(?:\?|\.?$)/i.exec(sentence);
            if (found) {
                const [first] = found[1].split(/,?\s+or\s+/i);
                if (tailRisky || RISKY.test(first) || EN_OPEN_INTERROGATIVE.test(sentence)) return null;
                const action = fit(swapEn(first.replace(/,?\s*(?:if you(?:'d| would)? (?:like|want)|next|now)$/i, '')), false);
                return action ? `Yes, please ${action}` : 'Yes, please go ahead';
            }
            if (/\b(?:ready to (?:proceed|start|continue)|ok(?:ay)? to (?:proceed|start|continue)|can I (?:proceed|start|continue))\b.*\?/i.test(sentence)) {
                if (tailRisky) return null;
                return 'Yes, go ahead';
            }
        }
    }
    return null;
}

function choice(text: string, zh: boolean): string | null {
    const lines = text.trim().split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) return null;
    const tailSentences = lines
        .slice(-2)
        .flatMap((line) => line.split(/(?<=[。！？?!])/).map((s) => s.trim()).filter(Boolean));
    if (tailSentences.length === 0) return null;
    const lastSentence = tailSentences[tailSentences.length - 1];
    // Match either the very last sentence or a question sentence in the final 2 non-empty lines
    // (e.g. "你倾向哪个？我可以先出原型。"), never an earlier non-question step bullet like "2. 请选择语言".
    const askCandidates = [lastSentence];
    for (const sentence of tailSentences) {
        if (/[？?]$/.test(sentence) && !askCandidates.includes(sentence)) {
            askCandidates.push(sentence);
        }
    }
    const asks = zh
        ? /(?:(?:你|您)(?:更)?(?:倾向|想选|选|希望|觉得|偏好)|选哪|哪(?:个|种|一种|一个|条)(?:方案|方式|深度|更|好|合适)?|请选择|请(?:你|您)?拍板|(?:你|您)来定|(?:你|您)拍板)[^\n]{0,50}[？?。]?$/
        : /\b(?:which (?:one|option|approach|of these|would|do)|what would you prefer|your call|pick one|let me know which)\b[^\n]{0,80}[?.]?$/i;
    if (!askCandidates.some((candidate) => asks.test(candidate))) return null;
    const options = listItems(text);
    if (options.length < 2) return null;
    if (options.some((item) => RISKY.test(item.label))) return null;
    const pick = options.find((item) => item.recommended);
    if (!pick) return zh ? '按你推荐的方案来，并说明理由' : 'Go with the one you recommend, and say why';
    const label = fit(pick.label, zh);
    if (!label) return null;
    const mark = pick.mark ? (zh ? `方案 ${pick.mark.toUpperCase()}：` : `option ${pick.mark.toUpperCase()}: `) : '';
    return zh ? `选${mark || '：'}${label}` : `Go with ${mark}${label}`;
}

function nextStep(text: string, zh: boolean): string | null {
    const heading = zh
        ? /^[ \t]*(?:#{1,4}[ \t]*)?(?:建议的?)?(?:下一步|后续(?:步骤|工作|建议|计划)?|接下来|待办|剩余(?:工作|事项)?)(?:建议|计划|可以|可做|事项)?[^\n]{0,12}[：:]?[ \t]*$/m
        : /^[ \t]*(?:#{1,4}[ \t]*)?(?:suggested |recommended |possible )?(?:next steps?|follow[- ]?ups?|remaining(?: work)?|to ?dos?|what's next)\b[^\n]{0,20}:?[ \t]*$/im;
    const found = heading.exec(text);
    if (!found) return null;
    const first = listItems(text.slice(found.index + found[0].length))[0];
    if (!first || RISKY.test(first.label)) return null;
    const label = fit(first.label, zh);
    return label ? (zh ? `继续下一步：${label}` : `Go ahead with the next step: ${label}`) : null;
}

const EDIT_TOOL = /^(?:edit|edit_file|multiedit|multi_edit|file_edit|write|write_file|write_to_file|save_file|notebookedit|apply_?patch|codexpatch|geminipatch|patch|str_replace.*|create_file|replace|replace_file_content|multi_replace_file_content)$/i;
const TEST_COMMAND = /\b(?:vitest|jest|pytest|playwright test|mocha|rspec|phpunit|(?:pnpm|npm|yarn|bun)(?: run| --\S+ \S+)* test\S*|node --test|cargo test|go test|gradlew? test|mvn test|swift test|xcodebuild test|tsc\b[^\n;&|]{0,120}--noEmit)\b/i;

/** Completed bookkeeping calls after the final assistant text do not mean the turn is unfinished. */
const BOOKKEEPING_TOOL = /^(?:update_steps|todowrite|todo_write|memory_add|memory_update|memory_evolves_revise|sync_thread|review_report|change_title|report_task|send_notification)$/i;

function baseToolName(name: string): string {
    const mcpSplit = name.split('__');
    const tail = mcpSplit[mcpSplit.length - 1] ?? name;
    const slashSplit = tail.split('/');
    return slashSplit[slashSplit.length - 1] ?? tail;
}

function isBookkeepingTool(name: string): boolean {
    return BOOKKEEPING_TOOL.test(baseToolName(name));
}

function extractShellCommand(input: unknown): string {
    if (!input || typeof input !== 'object') return '';
    const record = input as Record<string, unknown>;
    const raw = record.command ?? record.cmd ?? record.CommandLine ?? record.commandLine ?? record.script;
    const text = Array.isArray(raw)
        ? raw.map((part) => String(part ?? '')).join(' ')
        : typeof raw === 'string' ? raw : '';
    return text.length > MAX_COMMAND_CHARS ? text.slice(0, MAX_COMMAND_CHARS) : text;
}

function toolSignals(tools: ToolCallMessage[]) {
    let edited = false;
    let tests: 'none' | 'passed' | 'failed' = 'none';
    // Oldest first, so an edit after the last test run counts as unchecked again.
    const walk = (list: readonly Message[]) => {
        for (const message of list) {
            if (message.kind !== 'tool-call') continue;
            const { name, input, state } = message.tool;
            if (EDIT_TOOL.test(baseToolName(name)) && state === 'completed') { edited = true; tests = 'none'; }
            const command = extractShellCommand(input);
            if (TEST_COMMAND.test(command)) tests = state === 'error' ? 'failed' : 'passed';
            walk(message.children ?? []);
        }
    };
    walk(tools);
    return { edited, tests: tests as 'none' | 'passed' | 'failed' };
}

function isPlan(text: string, zh: boolean): boolean {
    const titled = zh
        ? /^[ \t]*(?:#{1,4}[ \t]*)?[^\n。]{0,16}(?:实施|执行|实现|改造|迁移|开发)?(?:方案|计划|步骤(?!记录|日志|结果))[^\n。]{0,10}[：:]?[ \t]*$/m
        : /^[ \t]*(?:#{1,4}[ \t]*)?[^\n.]{0,24}\b(?:plan|approach|steps)\b[^\n.]{0,16}:?[ \t]*$/im;
    if (!titled.test(text)) return false;
    const items = listItems(text);
    return items.length >= 2 && !items.some((item) => RISKY.test(item.label));
}

const DEPLOY_NEGATIVE_OR_PENDING = /失败|报错|异常|出错|未完成|尚未|还没|没有(?:上线|部署|发布|更新|同步)|(?:上线|部署|发布|更新|同步)(?:完成)?前|前请|排队|等待|中止|取消|回滚|\b(?:failed|error|not yet|before\s+(?:deploy|publish|releas)|pending|queued|aborted|cancelled|rolled back)\b/i;

function unverifiedDeployPrompt(text: string, replyZh: boolean, zh: boolean): string | null {
    if (text.length < (replyZh ? 32 : 80) || DEPLOY_NEGATIVE_OR_PENDING.test(text)) return null;
    const deployed = replyZh
        ? /已(?:完成|经)?[^\n。]{0,12}(?:上线|部署|发布|发版|更新|同步|替换|推送)|(?:上线|部署|发布|发版|更新|同步)(?:完成|完毕|生效)/
        : /\b(?:deployed|published|rolled out|updated live|pushed to production)\b/i;
    if (!deployed.test(text)) return null;
    const alreadyVerified = replyZh
        ? /验证通过|复核通过|回归通过|实机验证|浏览器验证|已验证|已复核/
        : /\b(?:verified live|e2e passed|all checks passed|browser verified)\b/i;
    if (alreadyVerified.test(text)) return null;
    const stagingOnly = /(?:测试环境|预发|测试机|staging|preview|\bdev\b)/i.test(text)
        && !/(?:正式|生产|线上|双中心|\bprod(?:uction)?\b)/i.test(text);
    if (stagingOnly) {
        return zh ? '帮我核验一下测试环境效果' : 'Verify the staging result';
    }
    return zh ? '帮我核验一下线上实际效果' : 'Verify the live result';
}

interface ResolvedFinishedTurn {
    newestFirst: readonly Message[];
    reply: Extract<Message, { kind: 'agent-text' }>;
    asked: string | null;
    tools: ToolCallMessage[];
}

function resolveFinishedTurn(messages: readonly Message[]): ResolvedFinishedTurn | null {
    if (messages.length === 0) return null;
    const newestFirst = messages[0].createdAt >= messages[messages.length - 1].createdAt ? messages : [...messages].reverse();
    const turn: Message[] = [];
    let asked: string | null = null;
    for (const message of newestFirst) {
        if (message.kind === 'user-text') { asked = message.displayText ?? message.text; break; }
        if (message.kind === 'agent-event' || (message.kind === 'agent-text' && (message.isThinking || !message.text.trim()))) continue;
        turn.push(message);
    }
    const tools = turn.filter((message): message is ToolCallMessage => message.kind === 'tool-call').reverse();
    if (tools.some(({ tool }) => tool.state === 'running' || tool.permission?.status === 'pending')) return null;

    // Allow completed trailing bookkeeping calls (e.g. checklist/memory updates) after the final reply,
    // while still refusing predictions when an actual work tool ran after the last assistant text.
    let reply: Extract<Message, { kind: 'agent-text' }> | null = null;
    for (const item of turn) {
        if (item.kind === 'agent-text') {
            reply = item;
            break;
        }
        if (item.kind === 'tool-call' && item.tool.state === 'completed' && isBookkeepingTool(item.tool.name)) {
            continue;
        }
        return null;
    }
    if (!reply) return null;
    return { newestFirst, reply, asked, tools };
}

/** Extracts compact recent context for the optional server-side LLM predictor when a turn has cleanly finished. */
export function extractComposerPredictionContext(messages: readonly Message[]): ComposerPredictionContext | null {
    const resolved = resolveFinishedTurn(messages);
    if (!resolved) return null;
    const { newestFirst, reply, asked, tools } = resolved;
    const replyPlain = plain(stripPemLinear(stripInlineComposerPrediction(reply.text)));
    // Never forward a turn whose closing ask or listed options propose a destructive/production-risk action.
    if (hasRiskyClosing(replyPlain) || listItems(replyPlain).some((item) => RISKY.test(item.label))) return null;
    const zh = CJK.test(replyPlain) || Boolean(asked && CJK.test(asked));

    // Walk newest-first to gather up to 4 alternating user/assistant messages ending on `reply`.
    const collected: Array<{ role: 'user' | 'assistant'; text: string }> = [];
    let reachedReply = false;
    for (const message of newestFirst) {
        if (!reachedReply) {
            if (message.id === reply.id) {
                reachedReply = true;
                const clean = tidy(replyPlain);
                if (clean) collected.push({ role: 'assistant', text: clean.slice(-1600) });
            }
            continue;
        }
        if (message.kind === 'user-text') {
            const clean = tidy(plain(stripPemLinear(message.displayText ?? message.text)));
            if (clean && collected[collected.length - 1]?.role !== 'user') {
                collected.push({ role: 'user', text: clean.slice(0, 600) });
            }
        } else if (message.kind === 'agent-text' && !message.isThinking && message.text.trim()) {
            const clean = tidy(plain(stripPemLinear(stripInlineComposerPrediction(message.text))));
            if (clean && collected[collected.length - 1]?.role !== 'assistant') {
                collected.push({ role: 'assistant', text: clean.slice(-600) });
            }
        }
        if (collected.length >= 4) break;
    }

    const turns = collected.reverse();
    if (turns.length === 0 || turns[turns.length - 1].role !== 'assistant') return null;

    return {
        turnId: reply.id,
        turns,
        toolSummary: toolSignals(tools),
        language: zh ? 'zh' : 'en',
    };
}

/** The likely next message for the turn the session has just finished, or null. */
export function predictComposerInput(messages: readonly Message[]): ComposerPrediction | null {
    const resolved = resolveFinishedTurn(messages);
    if (!resolved) return null;
    const { reply, asked, tools } = resolved;

    const cleanReplyText = stripInlineComposerPrediction(reply.text);
    const text = plain(cleanReplyText);
    // Offers and lists are answered in the reply's own words; the rest in the user's language when it is Chinese.
    const replyZh = CJK.test(text);
    const zh = replyZh || Boolean(asked && CJK.test(asked));
    const answer = (rule: PredictionRule, value: string): ComposerPrediction => ({ turnId: reply.id, text: value, rule });

    // Tier 1: inline piggyback prediction emitted at the end of the main model's reply.
    // Still subject to deterministic risky-closing, risky-list-option, destructive-action, and assistant-voice guards.
    const rawInline = extractInlineComposerPrediction(reply.text);
    const replyHasRiskyList = listItems(text).some((item) => RISKY.test(item.label));
    if (rawInline) {
        if (hasRiskyClosing(text) || replyHasRiskyList) return null;
        if (RISKY.test(rawInline) || INLINE_PAYLOAD_RISKY.test(rawInline)) return null;
        const inlineText = sanitizeInlinePrediction(rawInline, CJK.test(rawInline) || zh);
        if (inlineText) return answer('inline', inlineText);
    }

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
    if (text.length > (replyZh ? 300 : 700) && (cleanReplyText.match(/^#{1,4}\s/gm)?.length ?? 0) >= 2 && /报告|总结|复盘|分析|调研|对比|\b(?:report|summary|analysis|findings|comparison|review)\b/i.test(text)) {
        return answer('share-report', zh ? '把结论整理成一段可以直接转发的摘要' : 'Turn the conclusions into a short summary I can share');
    }
    const deployCheck = unverifiedDeployPrompt(text, replyZh, zh);
    if (deployCheck) return answer('verify-deploy', deployCheck);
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
    input: { prediction: string; text: string; selection: { start: number; end: number }; menuOpen: boolean; acceptOnEmptySpace?: boolean },
): 'accept' | 'dismiss' | null {
    if (input.menuOpen || event.shiftKey || event.ctrlKey || event.metaKey) return null;
    if (continuePrediction(input.prediction, input.text) === null) return null;
    if (event.key === 'Escape') return 'dismiss';
    if (event.key === 'Tab') return 'accept';
    if (input.acceptOnEmptySpace && input.text.length === 0 && (event.key === ' ' || event.key === 'Spacebar')) return 'accept';
    const atEnd = input.selection.start === input.selection.end && input.selection.end === input.text.length;
    return event.key === 'ArrowRight' && atEnd ? 'accept' : null;
}
