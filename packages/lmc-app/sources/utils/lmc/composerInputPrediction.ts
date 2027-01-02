/**
 * What the user is likely to answer next, read from the last reply: an offer, a choice, a next step, a
 * plan, or work left unchecked. Local rules run synchronously on this device with zero latency; when the
 * server also advertises an opt-in fast LLM predictor, `useComposerPrediction` fills unmatched turns
 * asynchronously while keeping local rules as the instant baseline and never swapping visible text.
 */
import { extractInlineComposerPrediction, stripInlineComposerPrediction } from 'lmc-wire';
import type { SessionState } from '@/sync/sessionState';
import type { Message, ToolCallMessage } from '@/sync/typesMessage';
import { resolvePatrolWakeup } from './patrolWakeup';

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
const RISKY_SOURCE = String.raw`删除|删掉|删了|删库|清库|清空|清除|清理掉|(?<!测试|代码|分支|行|语句)覆盖(?!率|范围|度|面|情况|不足|(?<=(?:流量|场景|功能|需求|用例)覆盖)(?:边界|缺失|缺口|占比|比例|指标)(?!表|库|数据|配置|文件|字段|值|记录))|(?<!最)强(?:制)?推(?:送)?(?!理)|合并到\s*(?:main|master)\s*并推|回滚(?:生产|线上|正式|到上|版本)|格式化(?:一下)?磁盘|移除[^\n。]{0,12}(?:表|库|数据|文件|目录|容器|镜像|分支|配置|服务)|重置(?:生产|线上|正式|数据)?库|销毁|卸载|(?<!已|已经|刚)(?:上线|发版|发布(?:到|版本|上线|正式|生产)?)(?!前请|完成|完毕|成功|效果|状态)|部署[^\n。]{0,12}到(?:生产|正式|线上)|推(?:送|到)?(?:生产|正式|线上)|\b(?:delet(?:e|ing|ed)|drop(?:ping|ped)?|wip(?:e|ing|ed)|eras(?:e|ing|ed)|truncat(?:e|ing|ed)|overwrit(?:e|ing|ten)|purg(?:e|ing|ed)|destroy(?:ing|ed)?|uninstall(?:ing|ed)?|force[- ]push|git\s+push\s+(?:-f|--force)\b|git\s+reset\s+--hard\b|rm\s+-[a-z]*r[a-z]*\b|remove\s+[^\n.]{0,24}\b(?:tables?|db|database|files?|dirs?|directories|containers?|images?|data|records?)\b|reset\s+[^\n.]{0,20}\b(?:db|database)\b|roll\s*back\s+[^\n.]{0,20}\b(?:prod\w*|release|deployment|previous)\b|deploy\s+[^\n.]{0,20}\bto\s+prod\w*\b|publish\s+(?:the\s+)?release\b)\b`;
const RISKY = new RegExp(RISKY_SOURCE, 'i');

const INLINE_PAYLOAD_RISKY = /(?:合并到|推送到?|部署(?:上去|到|吧|$)|发布(?:到|版本|吧|$)|(?<!已|已经|刚)上线(?!效果|状态)|发版|付款|支付|转账|扣款|发给(?:客户|外部|全员|所有人)|群发|\b(?:git\s+push|merge\s+(?:into|to)\s+\S+|deploy|publish|nuke|pay|wire\s+money|send\s+(?:it\s+)?to\s+(?:the\s+)?(?:client|customer|everyone|all))\b)/i;

const CLAUSE_PROPOSAL_OR_QUESTION_RE = /(?:[？?]|吗|么|要不要|需不需要|是否要|是否需要|能否|可否|请确认|确认后|同意后|拍板后|开始执行|下一步|接下来要|需要我|由我|\b(?:shall|should|would\s+you|do\s+you\s+want|want\s+me\s+to|ready\s+to|going\s+to|will|please\s+confirm)\b)/i;
const ZH_PAST_PREFIX_RE = /(?:均已|皆已|早已|早就|此前已?|之前已?|先前已?|刚才已?|刚刚|已经|已|已修复|修复了|已解决|解决了|已排查|排查了|避免了|防止)/g;
const ZH_NEGATION_BEFORE_MARKER_RE = /(?:未能|没能|尚未|还没|还未|没有|并未|暂未|未|没)$/;
const ZH_SAFE_GAP_LOCATION_RE = /^(?:在|于)\s*(?:[A-Za-z0-9._/:+-]{1,24}|(?:测试|正式|生产|线上|双中心|本地|昨日|昨天|前天|上周|此前|之前)(?:环境|版本|节点|分支|机)?)\s*/;
const ZH_SAFE_GAP_ADVERB_RE = /^(?:完成了|完成|全部|完全|彻底|同步|正式|顺手|自动|直接|成功|顺利|提前|分别|统一|一并|重新|再次|构建|更新|打包|修复|测试|校验|经|并)\s*/;
const ARTIFACT_PREP_AFTER_RE = /^[^\n，,。！？?!；;]{0,36}(?:脚本|命令|代码|工具|配置|流水线|任务|sql|迁移|计划|方案|步骤|清单|准备|\b(?:scripts?|commands?|code|tools?|configs?|migrations?|runbooks?|jobs?|pipelines?|queries|query|prs?|patches?|plans?)\b)/i;
const EN_PAST_PARTICIPLE_PREFIX_RE = /\b(?:already(?:\s+(?:been|got))?|has\s+been|have\s+been|was|were|just|previously)\s+$/i;
const EN_BUGFIX_PREFIX_RE = /\b(?:fixed|resolved|investigated|debugged|addressed|avoided|prevented)\s+(?:the\s+|a\s+|an\s+)?$/i;
const EN_PAST_PARTICIPLE_MATCH_RE = /\b(?:deleted|dropped|wiped|erased|truncated|overwritten|purged|destroyed|uninstalled|removed|rolled\s*back|deployed|published)\b/i;
const EN_NEGATION_BEFORE_RE = /\b(?:not|never|haven't|hasn't|wasn't|weren't|don't|didn't|won't|can't|cannot)\s+(?:\w+\s+){0,2}$/i;

/**
 * When a reply mentions a destructive or release word even in completed past tense, Tier 1 inline
 * predictions must START with a known harmless follow-up action AND contain no bare agreement,
 * mixed trailing approval ("检查一下，没问题就继续", "Review and proceed"), or carry-over/target action.
 */
const RISKY_CONTEXT_SAFE_PAYLOAD_HEAD_RE = /^(?:(?:好(?:的)?|可以|行|嗯|yes|ok(?:ay)?|sure)[，,、\s]+)?(?:(?:请|麻烦|帮我|顺便|先|再|继续|please)\s*)*(?:(?:跑|补齐?|写|加|增加)[^\n，,。！？?!；;]{0,12}(?:测试|单测|回归|用例|说明|文档|注释|摘要)|检查|核验|验证|复核|排查|查看|看看|看一下|看下|总结|整理|解释|说明|对比|优化|梳理|把[^\n，,。！？?!；;]{1,20}(?:标为|标记为?|设为|切为|切换为|开放|整理成|总结成|导出为?)|(?:run|add|write|update)\s+(?:the\s+|a\s+|an\s+|some\s+|unit\s+|regression\s+)?(?:tests?|test\s+suite|commit\s+message|docs?|documentation|summary|notes?|comments?)\b|(?:check|verify|review|inspect|compare|summarize|explain|show\s+me|document|optimize|audit)\b)/i;
const RISKY_CONTEXT_TRAILING_CONSENT_RE = /就|再|然后|之后|开始|继续|动手|往下|下一步|直接|\b(?:go|start|begin|move|carry|keep|finish)\b/i;
const RISKY_CONTEXT_BARE_OR_EXEC_PAYLOAD_RE = /^(?:(?:好(?:的)?|可以|行|中|嗯|同意|确认|没问题|明白|收到|ok(?:ay)?|yes|yep|yeah|sure|sounds?\s+good|looks?\s+good|lgtm|approved?|agreed?)[，,、\s]*(?:(?:请|麻烦|帮我|就|直接|现在|立刻|马上|顺手)?(?:开始|继续|执行|运行|启动|触发|跑(?:一下|一遍|一次)?|来(?:一下|一遍|一次)?|做(?:一下|一遍|一次)?|试试|重试|重跑|动手|推进|处理|搞定|这么办|就这么办|按(?:这个|你说的|推荐|方案\s*\w*)(?:来|做|办|执行)?|选(?:方案|选项)?\s*\w*|(?:please\s+)?(?:go\s+ahead|proceed|continue|start|run(?:\s+(?:it|this|that|now))?|execute(?:\s+(?:it|this|that|now))?|apply(?:\s+(?:it|this|that|now))?|trigger(?:\s+(?:it|this|that|now))?|kick\s+(?:it|this)\s+off|do\s+(?:it|this|that|so)|retry|option\s+\w+))[吧啊呀呢]?|)?|选(?:方案|选项)?\s*[A-Za-z0-9]+|(?:请|帮我|直接|现在)?(?:开始|继续|执行|运行|启动|触发|重试|重跑|跑(?:一下|一遍|一次)?|按(?:这个|你说的|推荐)(?:来|做|办)?|go\s+ahead|proceed|continue|start|run\s+(?:it|this|that)|execute\s+(?:it|this|that)|apply\s+(?:it|this|that)|trigger\s+(?:it|this|that)|kick\s+(?:it|this)\s+off|do\s+(?:it|this|that)|retry|pick\s+option\s+\w+|option\s+\w+)[吧啊呀呢]?)$/i;
const RISKY_CONTEXT_CARRY_OR_TARGET_PAYLOAD_RE = /(?:掉|弄|表|库|环境|节点|容器|镜像|集群|分支|主干|脚本|命令|任务|流水线|生产|正式|线上|剩下|其余|其他|同样|照做|照搬|再来|再跑|再试|也来|也做|也清|也删|也推|一起|一并|处理|清空?|删|推|发版|发布|部署|回滚|执行|运行|启动|触发|重跑|接着|没问题就|通过就|通过后|完就|完了就|按计划|就继续|后继续|再继续|进行|\b(?:tables?|dbs?|databases?|envs?|environments?|prods?|production|staging|containers?|images?|clusters?|branch(?:es)?|main|master|scripts?|commands?|jobs?|pipelines?|migrations?|queries|query|same|rest|remaining|others?|again|too|also|next|it|this|that|them|apply|trigger|kick|execute|deploy|publish|push|merge|rollback|proceed|continue|then)\b)/i;

function isUnsafeInlinePayloadInRiskyContext(payload: string): boolean {
    const head = RISKY_CONTEXT_SAFE_PAYLOAD_HEAD_RE.exec(payload);
    if (!head) return true;
    if (RISKY_CONTEXT_TRAILING_CONSENT_RE.test(payload.slice(head[0].length))) return true;
    // A bare approval/execution command cannot start with these unambiguous follow-up verbs.
    return (!/^(?:检查|核验|验证|复核|排查|查看|总结|整理|解释|说明|对比|优化|梳理|把)/.test(payload)
            && RISKY_CONTEXT_BARE_OR_EXEC_PAYLOAD_RE.test(payload))
        || RISKY_CONTEXT_CARRY_OR_TARGET_PAYLOAD_RE.test(payload);
}

function isSafeZhPastGap(rawGap: string): boolean {
    let rest = rawGap.trim();
    if (!rest) return true;
    if (rest.length > 24) return false;
    for (let step = 0; step < 6 && rest.length > 0; step += 1) {
        const loc = ZH_SAFE_GAP_LOCATION_RE.exec(rest);
        if (loc) {
            rest = rest.slice(loc[0].length);
            continue;
        }
        const adv = ZH_SAFE_GAP_ADVERB_RE.exec(rest);
        if (adv) {
            rest = rest.slice(adv[0].length);
            continue;
        }
        return false;
    }
    return rest.length === 0;
}

function isCompletedOrBenignFactInClause(before: string, matchText: string, after: string): boolean {
    if (ARTIFACT_PREP_AFTER_RE.test(after)) return false;
    // Benign UI component nouns ("删除按钮样式优化") and verification/report headings ("双中心发版核验")
    // are exempt ONLY inside the Tier 1 tag path (where strict risky-context payload guards still apply).
    if (/^删除$/.test(matchText) && /^(?:按钮|图标|弹窗|确认框|样式|入口|文案)(?!文件|目录|配置|服务|组件|表|库)/.test(after)) return true;
    if (/^(?:上线|发版|发布)/.test(matchText) && /^(?:核验|验证|复核|检查|结果|日志|记录|报告|说明|摘要)/.test(after)) return true;

    if (!before) return false;

    const enBugfix = EN_BUGFIX_PREFIX_RE.exec(before);
    if (enBugfix && !EN_NEGATION_BEFORE_RE.test(before.slice(0, enBugfix.index))) {
        return true;
    }
    const enPast = EN_PAST_PARTICIPLE_PREFIX_RE.exec(before);
    if (enPast && EN_PAST_PARTICIPLE_MATCH_RE.test(matchText) && !EN_NEGATION_BEFORE_RE.test(before.slice(0, enPast.index))) {
        return true;
    }

    ZH_PAST_PREFIX_RE.lastIndex = 0;
    let marker: RegExpExecArray | null;
    while ((marker = ZH_PAST_PREFIX_RE.exec(before)) !== null) {
        const beforeMarker = before.slice(0, marker.index);
        if (ZH_NEGATION_BEFORE_MARKER_RE.test(beforeMarker)) continue;
        const gap = before.slice(marker.index + marker[0].length);
        if (!isSafeZhPastGap(gap)) continue;
        return true;
    }
    return false;
}

/** True when any sub-clause proposes or threatens a destructive/production-release action rather than reporting a completed past fact. */
export function hasRiskyProposal(text: string): boolean {
    if (!RISKY.test(text)) return false;
    const clauses = /[。！？?!；;，,\n.]/.test(text)
        ? text.split(/(?<=[。！？?!；;，,\n])|(?<=\.)(?=\s|$)/) : [text];
    const riskyGlobal = new RegExp(RISKY_SOURCE, 'gi');
    for (const clause of clauses) {
        if (!clause.trim()) continue;
        if (CLAUSE_PROPOSAL_OR_QUESTION_RE.test(clause)) {
            if (RISKY.test(clause)) return true;
            continue;
        }
        riskyGlobal.lastIndex = 0;
        let match: RegExpExecArray | null;
        // Repeated log entries often have identical local context. Reuse only an exact
        // benign match; still scan the entire clause for new proposals and negations.
        let lastWindow = '', lastOffset = -1, lastLength = -1;
        while ((match = riskyGlobal.exec(clause)) !== null) {
            const offset = Math.min(28, match.index);
            const window = clause.slice(match.index - offset, riskyGlobal.lastIndex + 48);
            if (offset !== lastOffset || match[0].length !== lastLength || window !== lastWindow) {
                if (!isCompletedOrBenignFactInClause(window.slice(0, offset), match[0], window.slice(offset + match[0].length))) return true;
                lastWindow = window;
                lastOffset = offset;
                lastLength = match[0].length;
            }
            if (match[0].length === 0) riskyGlobal.lastIndex += 1;
        }
    }
    return false;
}

const ASSISTANT_VOICE = /^(?:(?:好的|没问题|当然|明白)[，,]?\s*我(?:来|马上|立刻|现在|可以|先)(?:继续|再|直接)?(?:帮你|为您|给你|处理|继续)|我可以(?:继续|先|直接|马上|再)?(?:帮你|为您|给你|提供)|需要我[^？?]{0,30}吗|要不要我|是否需要我|如果您?(?:还有|需要)|请问(?:您|你)?还有|Sure,\s*I(?:'ll| can| will)|Would you like me to|Do you want me to|Shall I\b|I(?:'ll| will| can)(?: now| go ahead and)? (?:help|add|update|fix|run|continue|start|create|implement|make)\b|Here(?:'s| is)|As an AI\b|Let me know if you)/i;

const PLACEHOLDER_OR_HTML = /(?:one short likely next message|short user-voice next message|user's first-person voice|yulor-next|<\/?[a-z][a-z0-9-]*[\s/>])/i;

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

function closingTail(text: string): string {
    return text.trim().split('\n').filter((line) => line.trim()).slice(-5).join('\n').slice(-600);
}

/** Strict closing risky-word check shared with the server predictor: any destructive/release term blocks fallback rules and LLM calls. */
export function hasRiskyClosing(text: string): boolean {
    return RISKY.test(closingTail(text));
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
    // Any destructive or production-release word anywhere in the closing tail or listed steps suppresses one-key consent in local rules.
    const tailRisky = RISKY.test(tail) || listItems(text).some((item) => RISKY.test(item.label));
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

const MAX_SKIPPED_ROUTINE_TURNS = 10;
const MAX_ROUTINE_REPLIES_INSPECTED = 8;
const ROUTINE_CLEAN_ZERO_RE = /(?:(?<![\d.])(?:0|零)[ \t]*(?:(?:个|项|条|处|次|份|件|笔|行|台|组|起)[ \t]*)?(?:失败|报错|异常|错误|告警|故障|阻断|超时|过期|中断|blocked)(?:跳过|数|量|数量|总数|计数|条数|项数|个数|次数|条目|记录)?|(?:失败|报错|异常|错误|告警|故障|阻断)(?:数|量|数量|总数|计数|条数|项数|个数|次数|条目|记录|项|条|个|次|处|份|件)?[ \t]*(?:(?:===|=|:|：)[ \t]*)?0(?![\d./])(?=[ \t]*(?:(?:个|项|条|处|次|份|件|笔|行|台|组|起)[ \t]*)?(?:[，,。；;、|)）\n]|$))|(?<![\d０-９一二两三四五六七八九十百千多几][ \t]{0,3}(?:(?:个|项|条|处|次|份|件|笔|行|台|组|起)[ \t]{0,3})?(?:严重|新增|新)?)(?:(?:失败|报错|异常|错误|告警|故障|阻断|超时|过期|中断)跳过|(?:超时|过期|中断)(?:数|量|数量|总数|计数|条数|项数|个数|次数|条目|记录|项|条|个|次|处|份|件)?)[ \t]*(?:(?:===|=|:|：)[ \t]*)?0(?![\d./])(?=[ \t]*(?:(?:个|项|条|处|次|份|件|笔|行|台|组|起)[ \t]*)?(?:[，,。；;、|)）\n]|$))|(?:无|未发现|未出现|没有新增|没有|并未|暂未|零)[ \t]*(?:发现|出现|新增)?(?:任何)?(?:异常|报错|错误|失败|告警|故障|根因|问题)(?:跳过|记录|条目)?|(?:无|未见|未发现|未出现|未发生|未触发|没有新增|没有|并未|暂未|零)[ \t]*(?:发现|出现|新增|发生|触发)?(?:任何)?(?:失败|报错|异常|错误|告警|故障|阻断|超时|过期|中断)(?:跳过|记录|条目)?(?=[ \t]*(?:[，,。；;、|)）\n且并和与及或]|$))|未(?:报错|失败|超时|过期|中断|异常)(?=[ \t]*(?:[，,。；;、|)）\n且并和与及或]|$))|\b(?:0|zero|no)[ \t]+(?:failed|failures?|errors?|exceptions?|alerts?|incidents?|issues?|problems?|timeouts?|broken)\b|\b(?:blocked|failed|failures?|errors?|exceptions?|alerts?|incidents?|timeouts?|skipped[_ -]?broken|failed[_ -]?count|errors?[_ -]?count|alerts?[_ -]?count|exception[_ -]?count)[ \t]*(?:(?:===|=|:)[ \t]*)?0(?![\d./])(?=[ \t]*(?:[，,。.;；、|)）\n]|$)))/gi;
const ROUTINE_ALERT_OR_FINDING_RE = /(?:根因|根本原因|原因是|问题出在|失败|报错|错误|异常|告警|中断|超时|未启动|故障|崩溃|宕机|不可用|不可达|挂了|拒绝|过期|尽快处理|\b(?:root cause|caused by|failed|failures?|errors?|exceptions?|alerts?|incidents?|unhealthy|crashed|timeout|timed out|down|unavailable|refused)\b)/i;

function isRoutineUserMessage(message: Extract<Message, { kind: 'user-text' }>): boolean {
    return resolvePatrolWakeup(message)?.kind === 'routine';
}

interface ResolvedFinishedTurn {
    newestFirst: readonly Message[];
    reply: Extract<Message, { kind: 'agent-text' }>;
    asked: string | null;
    tools: ToolCallMessage[];
    isRoutine: boolean;
}

interface ParsedFinishedTurn extends ResolvedFinishedTurn {
    replies: string[];
    repliesTruncated: boolean;
    nextStartIdx: number;
}

function parseFinishedTurnAt(newestFirst: readonly Message[], startIdx: number): ParsedFinishedTurn | null {
    const turn: Message[] = [];
    let userMsg: Extract<Message, { kind: 'user-text' }> | null = null;
    let nextStartIdx = newestFirst.length;
    for (let i = startIdx; i < newestFirst.length; i += 1) {
        const message = newestFirst[i];
        if (message.kind === 'user-text') {
            userMsg = message;
            nextStartIdx = i + 1;
            break;
        }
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
    const replies: string[] = [];
    let repliesTruncated = false;
    for (const item of turn) {
        if (item.kind === 'agent-text') {
            if (replies.length >= MAX_ROUTINE_REPLIES_INSPECTED) {
                repliesTruncated = true;
                break;
            }
            replies.push(item.text);
        }
    }
    return {
        newestFirst,
        reply,
        replies,
        repliesTruncated,
        asked: userMsg ? (userMsg.displayText ?? userMsg.text) : null,
        tools,
        isRoutine: userMsg ? isRoutineUserMessage(userMsg) : false,
        nextStartIdx,
    };
}

const ROUTINE_QUOTED_DOC_TITLE_RE = /(?:(?<![^\s|；;、，,。：:（(])`(?:(?!超出|超过|低于|高于|违反|触发|已|被)[^`\n。！？?!，,：:；;]){2,72}?(?:规范|红线|标准|口径|边界|手册|准则|策略|原则|基线|SOP)`|《(?:(?!超出|超过|低于|高于|违反|触发|已|被)[^》\n。！？?!，,：:；;]){2,72}?(?:规范|红线|标准|口径|边界|手册|准则|策略|原则|基线|SOP)》)/g;
const ROUTINE_COVERAGE_COUNT_RE = /(?<![误将会要拟备划算可能被量新接始行制地以去再在外想][ \t]{0,2})覆盖[ \t]{0,2}(?:了[ \t]{0,2})?\d{1,6}[ \t]{0,2}(?:个|名|位|套|类|种)?[ \t]{0,2}(?:知识)?(?:账号|成员|用户|人员|人|部门|团队|场景|用例|语种|语言|人群|流量|类目)(?=[ \t]*(?:[，,。；;、|)）\n]|[与和及][ \t]*\d|$))/g;

function sanitizeRoutineReceiptForCheck(rawStripped: string): string {
    const withoutDocTitles = rawStripped.replace(ROUTINE_QUOTED_DOC_TITLE_RE, (match) => (
        CLAUSE_PROPOSAL_OR_QUESTION_RE.test(match) ? match : ' '
    ));
    return plain(stripPemLinear(withoutDocTitles)).replace(ROUTINE_COVERAGE_COUNT_RE, ' ');
}

/**
 * Inspects a completed routine turn to decide whether it requires user attention (so we must NOT
 * skip past it to an older human turn). Returns:
 * - `'block'` when an interleaved earlier reply inside the segment contains a risky closing/list
 *   (or the segment exceeded the bounded reply inspection cap), so NO suggestion may show.
 * - `'keep'` when the routine itself has an inline tag, failed tests, a risky closing/list, an
 *   offer/question/choice, or an alert/failure/root-cause finding (so the routine stays on top).
 * - `'quiet'` when it is a clean routine status receipt that may safely defer to the prior human turn.
 */
function classifyRoutineTurn(turn: ParsedFinishedTurn): 'block' | 'keep' | 'quiet' {
    let keep = toolSignals(turn.tools).tests === 'failed';
    for (let i = 0; i < turn.replies.length; i += 1) {
        const raw = turn.replies[i];
        const stripped = stripInlineComposerPrediction(raw);
        const text = plain(stripPemLinear(stripped));
        const hasRiskyList = listItems(text).some((item) => RISKY.test(item.label));
        if (i > 0) {
            if (hasRiskyClosing(text) || hasRiskyList) return 'block';
            if (keep) continue;
            if (
                extractInlineComposerPrediction(raw)
                || CLAUSE_PROPOSAL_OR_QUESTION_RE.test(closingTail(text))
                || ROUTINE_ALERT_OR_FINDING_RE.test(text.replace(ROUTINE_CLEAN_ZERO_RE, ' '))
            ) {
                keep = true;
            }
            continue;
        }
        const hasProposalOrTag = Boolean(extractInlineComposerPrediction(raw))
            || CLAUSE_PROPOSAL_OR_QUESTION_RE.test(closingTail(text));
        const receiptText = hasProposalOrTag ? text : sanitizeRoutineReceiptForCheck(stripped);
        if (hasRiskyList || hasRiskyClosing(receiptText)) {
            keep = true;
            continue;
        }
        if (keep) continue;
        if (
            hasProposalOrTag
            || ROUTINE_ALERT_OR_FINDING_RE.test(receiptText.replace(ROUTINE_CLEAN_ZERO_RE, ' '))
        ) {
            keep = true;
        }
    }
    if (keep) return 'keep';
    return turn.repliesTruncated ? 'block' : 'quiet';
}

function isNewestFirst(messages: readonly Message[]): boolean {
    let firstSeq: number | undefined;
    let lastSeq: number | undefined;
    for (let i = 0; i < messages.length; i += 1) {
        const seq = messages[i].serverSeq;
        if (seq !== undefined) {
            if (firstSeq === undefined) firstSeq = seq;
            lastSeq = seq;
        }
    }
    if (firstSeq !== undefined && lastSeq !== undefined && firstSeq !== lastSeq) {
        return firstSeq > lastSeq;
    }
    return messages[0].createdAt >= messages[messages.length - 1].createdAt;
}

function resolveFinishedTurn(messages: readonly Message[]): ResolvedFinishedTurn | null {
    if (messages.length === 0) return null;
    const newestFirst = isNewestFirst(messages) ? messages : [...messages].reverse();
    const latest = parseFinishedTurnAt(newestFirst, 0);
    if (!latest) return null;
    if (!latest.isRoutine) return latest;

    const latestKind = classifyRoutineTurn(latest);
    if (latestKind === 'block') return null;
    if (latestKind === 'keep') return latest;

    let cursor = latest.nextStartIdx;
    for (let skipped = 0; skipped < MAX_SKIPPED_ROUTINE_TURNS && cursor < newestFirst.length; skipped += 1) {
        const prev = parseFinishedTurnAt(newestFirst, cursor);
        if (!prev) break;
        if (!prev.isRoutine) return prev;
        const prevKind = classifyRoutineTurn(prev);
        if (prevKind === 'block') return null;
        if (prevKind === 'keep') return prev;
        cursor = prev.nextStartIdx;
    }
    return latest;
}

const PROPOSED_ACTION_LIST_HEADING_RE = /(?:^[ \t]*(?:#{1,4}[ \t]*)?(?:建议的?)?(?:下一步|后续(?:步骤|工作|建议|计划)?|待办|剩余(?:工作|事项)?)(?:建议|计划|可以|可做|事项)?[^\n]{0,12}[：:]?[ \t]*$|^[ \t]*(?:#{1,4}[ \t]*)?[^\n。]{0,16}(?:实施|执行|实现|改造|迁移|开发)?(?:方案|计划|步骤(?!记录|日志|结果))[^\n。]{0,10}[：:]?[ \t]*$|^[ \t]*(?:#{1,4}[ \t]*)?(?:suggested |recommended |possible )?(?:next steps?|follow[- ]?ups?|remaining(?: work)?|to ?dos?|what's next)\b[^\n]{0,20}:?[ \t]*$|^[ \t]*(?:#{1,4}[ \t]*)?[^\n.]{0,24}\b(?:plan|approach|steps)\b[^\n.]{0,16}:?[ \t]*$)/im;
const CHOICE_ASK_TAIL_RE = /(?:(?:你|您)(?:更)?(?:倾向|想选|选|希望|觉得|偏好)|选哪|哪(?:个|种|一种|一个|条)(?:方案|方式|深度|更|好|合适)?|请选择|请(?:你|您)?拍板|(?:你|您)来定|(?:你|您)拍板|\b(?:which (?:one|option|approach|of these|would|do)|what would you prefer|your call|pick one|let me know which)\b)/i;

function isProposedActionList(text: string): boolean {
    if (/(?:下一步|后续|待办|剩余|方案|计划|步骤|next|follow|remaining|to ?dos?|plan|approach|steps)/i.test(text)
        && PROPOSED_ACTION_LIST_HEADING_RE.test(text)) return true;
    const tail = text.trim().split('\n').filter((line) => line.trim()).slice(-2).join('\n');
    return CHOICE_ASK_TAIL_RE.test(tail);
}

function hasRiskyProposedActionList(text: string): boolean {
    if (!isProposedActionList(text)) return false;
    // Lists inside proposed plans, choice prompts, or next-step to-dos are future actions, never completed past facts.
    return listItems(text).some((item) => RISKY.test(item.label));
}

/** Extracts compact recent context for the optional server-side LLM predictor when a turn has cleanly finished. */
export function extractComposerPredictionContext(messages: readonly Message[]): ComposerPredictionContext | null {
    const resolved = resolveFinishedTurn(messages);
    if (!resolved || resolved.isRoutine) return null;
    const { newestFirst, reply, asked, tools } = resolved;
    const replyPlain = plain(stripPemLinear(stripInlineComposerPrediction(reply.text)));
    // Never forward a turn whose closing ask or listed options involve a destructive/production-risk term.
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
    // Hard-block any uncompleted risky proposal in the closing tail or any risky item inside a proposed
    // plan/choice/next-step list; when a risky word only appears in completed closing facts or ordinary
    // summary bullets, allow the inline tag only when its own text passes the strict harmless-head guard.
    const rawInline = extractInlineComposerPrediction(reply.text);
    if (rawInline) {
        const tail = closingTail(text);
        if (hasRiskyProposal(tail) || hasRiskyProposedActionList(text)) return null;
        const strictRiskyContext = RISKY.test(tail) || listItems(text).some((item) => RISKY.test(item.label));
        if (RISKY.test(rawInline) || INLINE_PAYLOAD_RISKY.test(rawInline)) return null;
        const inlineText = sanitizeInlinePrediction(rawInline, CJK.test(rawInline) || zh);
        if (inlineText) {
            if (strictRiskyContext && isUnsafeInlinePayloadInRiskyContext(inlineText)) return null;
            return answer('inline', inlineText);
        }
        if (strictRiskyContext) return null;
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
    event: { key: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; repeat?: boolean },
    input: {
        prediction: string;
        text: string;
        selection: { start: number; end: number };
        menuOpen: boolean;
        acceptOnEmptySpace?: boolean;
        /** When true (default), Enter on an empty composer accepts and sends immediately; when false, Enter fills the composer for review. */
        enterSends?: boolean;
        /** When images/files/quotes are attached, Enter must send the attachment rather than hijacking into ghost text. */
        hasStructuredExtras?: boolean;
    },
): 'accept' | 'accept-and-send' | 'dismiss' | null {
    if (input.menuOpen || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return null;
    if (continuePrediction(input.prediction, input.text) === null) return null;
    if (event.key === 'Escape') return 'dismiss';
    if (event.key === 'Enter' && input.text.length === 0 && !input.hasStructuredExtras) {
        return input.enterSends === false ? 'accept' : 'accept-and-send';
    }
    if (event.key === 'Tab') return 'accept';
    if (input.acceptOnEmptySpace && input.text.length === 0 && !input.hasStructuredExtras && (event.key === ' ' || event.key === 'Spacebar')) return 'accept';
    const atEnd = input.selection.start === input.selection.end && input.selection.end === input.text.length;
    return event.key === 'ArrowRight' && atEnd ? 'accept' : null;
}
