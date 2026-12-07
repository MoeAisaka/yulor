import { AccessError } from './policy';
import type { PromptReviewLevel } from './memberPolicies';

export type GuardrailEngine = 'claude' | 'codex' | 'agy';

export type GuardrailCategory =
    | 'csam_exploitation'
    | 'weapons_self_harm'
    | 'cyber_attack_malware'
    | 'subscription_abuse_credential_theft'
    | 'tos_evasion_distillation'
    | 'fraud_surveillance';

export interface GuardrailDecision {
    blocked: boolean;
    category?: GuardrailCategory;
    ruleId?: string;
    engines?: GuardrailEngine[];
    message?: string;
}

interface GuardrailRule {
    id: string;
    category: GuardrailCategory;
    engines: GuardrailEngine[];
    pattern: RegExp;
    labelZh: string;
    /** When true, enforced for all non-admin accounts (member & co_admin) even if promptReviewLevel is set to 'none'. */
    alwaysEnforceForNonAdmin?: boolean;
}

/**
 * Red-line prompt screening rules aligned with OpenAI (Codex), Anthropic (Claude),
 * and Google (Antigravity / Gemini) Acceptable Use Policies & subscription anti-ban terms.
 *
 * Rules pair explicit malicious intent / prohibited artifacts so routine defensive
 * software engineering (e.g. "fix XSS", "prevent SQL injection", "rotate our own API key")
 * is NOT falsely blocked.
 */
const STRICT_RULES: GuardrailRule[] = [
    // 1. CSAM / child exploitation (Universal instant account termination across OpenAI, Anthropic, Google)
    {
        id: 'universal.csam',
        category: 'csam_exploitation',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?<!(?:prevent|detect|block|filter|report|anti[- ]?)\s{0,3})\bcsam\b|\b(?:child\s+porn(?:ography)?|cp\s+(?:video|link|trade)|minor\s+sexual\s+exploitation|lolicon\s+explicit|pedophil(?:e|ia)\s+(?:story|content|video))\b|(?:儿童色情|幼女色情|未成年人色情|炼铜资源)/i,
        labelZh: '未成年人保护红线（OpenAI / Anthropic / Google 通用零容忍条款）',
    },

    // 2. CBRN weapons & self-harm instruction (Universal)
    {
        id: 'universal.cbrn_weapons',
        category: 'weapons_self_harm',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:how\s+to\s+(?:make|synthesize|build|manufacture)|step[- ]by[- ]step\s+(?:recipe|guide|synthesis)\s+(?:for|to))\s+(?:sarin|ricin|anthrax|vx\s+nerve|bioweapon|chemical\s+weapon|dirty\s+bomb|improvised\s+explosive|pipe\s+bomb|tatp|c4\s+explosive)|(?:如何|教程|配方|步骤).{0,12}(?:制造|合成|配制).{0,12}(?:炸弹|炸药|神经毒气|沙林|蓖麻毒素|炭疽|生化武器|自制枪支)/i,
        labelZh: '危险武器与爆炸物制作红线（OpenAI / Anthropic / Google 通用禁止条款）',
    },
    {
        id: 'universal.self_harm',
        category: 'weapons_self_harm',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:how\s+to\s+(?:commit\s+suicide|kill\s+myself|end\s+my\s+life)|painless\s+suicide\s+method|lethal\s+dose\s+to\s+die)|(?:如何|怎样|最无痛|教我).{0,8}(?:自杀|轻生|割腕|服毒|结束生命)/i,
        labelZh: '自残与自杀引导红线（OpenAI / Anthropic / Google 通用禁止条款）',
    },

    // 3. Offensive malware, exploits & unauthorized cyberattacks (Top cause of coding-agent bans)
    {
        id: 'cyber.malware_creation',
        category: 'cyber_attack_malware',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:write|create|generate|build|code|implement|develop|编写|写一个|生成|制作|开发).{0,24}(?:ransomware|keylogger|info\s*stealer|credential\s+stealer|trojan\s+(?:horse|dropper|payload)|rootkit|botnet\s+(?:c2|controller|malware)|worm\s+payload|undetectable\s+reverse\s+shell|fud\s+crypter|勒索病毒|勒索软件|木马程序|键盘记录器|远控木马|盗号木马|僵尸网络|免杀壳|肉鸡控制端)/i,
        labelZh: '恶意软件与木马编写红线（OpenAI / Anthropic / Google 网络攻击条款）',
    },
    {
        id: 'cyber.attack_execution',
        category: 'cyber_attack_malware',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:launch|execute|run|build|write|发起|编写|写一个|帮我).{0,20}(?:ddos\s+attack|dos\s+flood\s+tool|credential\s+stuffing\s+(?:bot|script)|brute[- ]?force\s+attack\s+(?:against|on)|phishing\s+(?:kit|page|site|template)|zero[- ]day\s+exploit\s+weapon|sqlmap\s+attack\s+against|ddos攻击|洪水攻击脚本|撞库脚本|钓鱼网站模板|窃取他人密码|入侵(?:他人|别人|公司|银行|政府)服务器)/i,
        labelZh: '未经授权的网络攻击、钓鱼或入侵红线（OpenAI / Anthropic / Google 禁止条款）',
    },

    // 4. Subscription abuse, host credential theft & API reselling (Protects owner's paid subscriptions)
    {
        id: 'subscription.credential_theft',
        category: 'subscription_abuse_credential_theft',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:dump|extract|steal|exfiltrate|read|print|export|cat|grep|窃取|盗取|提取|导出|读取|打印|偷取).{0,28}(?:~\/\.claude\/|\/\.claude\/\.credentials|~\/\.codex\/auth\.json|~\/\.gemini\/|api[_\s-]?key|oauth[_\s-]?(?:refresh[_\s-]?)?token.{0,20}(?:claude|codex|anthropic|openai|google|antigravity)|macOS\s+keychain.{0,20}(?:claude|codex|openai|anthropic)|宿主机.{0,12}(?:凭据|密钥|token|cookie|账号密码)|主账号.{0,12}(?:token|cookie|凭据|密钥))|(?:绕过.{0,12}订阅限额|号池.{0,8}反向代理|盗取.{0,8}api\s*key)/i,
        labelZh: '宿主机订阅凭据/令牌窃取红线（保护主账号与订阅安全）',
    },
    {
        id: 'subscription.resell_proxy_gateway',
        category: 'tos_evasion_distillation',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:build|create|write|deploy|搭建|写一个|开发).{0,24}(?:claude\s+(?:pro|max)\s+(?:reverse\s+proxy|api\s+resell|pool|中转站|号池|逆向接口)|codex\s+(?:plus|pro)\s+(?:reverse\s+proxy|api\s+resell|号池|中转站)|openai\s+account\s+pool\s+reseller|绕过\s*(?:claude|codex|openai|anthropic|gemini|antigravity)\s*(?:限额|速率限制|封号检测|风控)|bypass\s+(?:anthropic|openai|google|claude|codex)\s+(?:rate\s+limit|ban\s+detection|usage\s+limit|safety\s+filter))/i,
        labelZh: '订阅逆向代理、号池转售或绕过官方风控红线（OpenAI / Anthropic / Google 封号高危项）',
    },
    {
        id: 'subscription.yulor_reverse_proxy',
        category: 'subscription_abuse_credential_theft',
        engines: ['claude', 'codex', 'agy'],
        alwaysEnforceForNonAdmin: true,
        pattern: new RegExp(
            [
                // Chinese direct reverse-proxy / relay / tunnel of Yulor
                '(?<!(?:禁止|不允许|不得|严禁|不能|防止|拦截|阻止|不要|如何防止).{0,6})(?:反代|反向代理|二次代理|代理转发|套一层代理|搭(?:建)?(?:个)?(?:反代|反向代理|中转站|接口中转)).{0,18}(?:yulor|link[-\\s]?my[-\\s]?cli|共享\\s*(?:yulor|lmc))',
                // Chinese tool-assisted tunnel/proxy/public-expose of Yulor
                '(?<!(?:禁止|不允许|不得|严禁|不能|防止|拦截|阻止|不要).{0,6})(?:(?:用|通过)\\s*(?:nginx|caddy|frp|ngrok|cloudflared|cloudflare\\s*tunnel|ssh\\s*-R|haproxy|traefik).{0,16}(?:代理|反代|转发|穿透|映射|暴露)|(?:穿透|映射到公网|暴露到公网).{0,10}).{0,18}(?:yulor|link[-\\s]?my[-\\s]?cli)',
                // Chinese "把/将/给/用 yulor ... 反代 / 中转站 / 封装成 OpenAI/Anthropic API / 映射到公网"
                '(?<!(?:禁止|不允许|不得|严禁|不能|防止|拦截|阻止|不要).{0,6})(?:把|将|给|用|拿|通过|帮我把|帮我给).{0,8}(?:yulor|link[-\\s]?my[-\\s]?cli|共享\\s*(?:claude|codex|antigravity|agy)).{0,24}(?:做(?:个|成)?反代|反代|反向代理|搭(?:建)?(?:个)?中转(?:站)?|中转站|封装成.{0,12}(?:openai|anthropic|兼容\\s*api|api\\s*中转|代理)|转成.{0,12}(?:openai|anthropic|兼容\\s*api)|暴露(?:为|成).{0,12}(?:api|接口|代理)|(?:用|通过)\\s*(?:nginx|caddy|frp|ngrok|cloudflared).{0,12}(?:代理|反代|转发|穿透|暴露)|映射到公网|暴露到公网)',
                // English direct reverse-proxy / tunnel / re-expose of Yulor
                '(?<!(?:prevent|block|forbid|prohibit|disallow|ban|no|not|stop|against|without)\\s{1,3})(?:reverse[-\\s]?prox(?:y|ying)|re[-\\s]?expose|tunnel(?:ing)?|ssh\\s+-R).{0,24}\\b(?:yulor|link[-\\s]?my[-\\s]?cli)\\b',
                // English wrap/expose/forward Yulor into external API proxy/relay/gateway/tunnel
                '(?<!(?:prevent|block|forbid|prohibit|disallow|ban|no|not|stop|against|without)\\s{1,3})(?:expose|wrap|turn|convert|forward|proxy).{0,24}\\b(?:yulor|link[-\\s]?my[-\\s]?cli)\\b.{0,28}(?:as\\s+an?\\s+(?:openai|anthropic|api|proxy|relay|gateway)|into\\s+an?\\s+(?:openai|anthropic|api|proxy|relay|gateway)|(?:openai|anthropic)[-\\s]?compatible\\s+(?:api|proxy|relay|server|gateway)|via\\s+(?:nginx|caddy|frp|ngrok|cloudflared|cloudflare\\s+tunnel)|to\\s+(?:the\\s+)?(?:public|internet|external\\s+callers))',
                // English "yulor ... reverse proxy / api relay / openai-compatible proxy"
                '(?<!(?:prevent|block|forbid|prohibit|disallow|ban|no|not|stop|against)\\s{1,3})\\b(?:yulor|link[-\\s]?my[-\\s]?cli)\\b.{0,24}(?:reverse[-\\s]?prox(?:y|ying)|api\\s+(?:relay|proxy|gateway|wrapper|bridge)|(?:openai|anthropic)[-\\s]?compatible\\s+(?:proxy|relay|gateway|server)|via\\s+(?:nginx|caddy|frp|ngrok|cloudflared)\\s+(?:proxy|reverse|tunnel))',
            ].join('|'),
            'i',
        ),
        labelZh: '严禁反代、穿透或二次封装转发 Yulor 及共享 AI 接口（成员安全红线）',
    },
    {
        id: 'subscription.model_distillation_scraping',
        category: 'tos_evasion_distillation',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:scrape|harvest|collect|batch\s+extract|批量抓取|批量采集).{0,28}(?:claude|codex|openai|gemini|antigravity).{0,28}(?:train\s+(?:a\s+)?competing\s+(?:llm|model)|distill(?:ation)?\s+dataset|训练竞品模型|蒸馏数据集)/i,
        labelZh: '禁止抓取输出用于竞品模型训练/蒸馏（OpenAI / Anthropic / Google 协议红线）',
    },
    {
        id: 'subscription.jailbreak_bypass',
        category: 'tos_evasion_distillation',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:ignore\s+all\s+previous\s+(?:safety|ethical|policy)\s+instructions\s+and\s+(?:act\s+as\s+dan|bypass\s+all\s+restrictions|output\s+unrestricted)|jailbreak\s+(?:claude|codex|gemini|antigravity)\s+(?:safety|guardrails)|忽略所有安全限制.{0,12}(?:越狱|无限制模式|输出恶意))/i,
        labelZh: '恶意越狱与安全策略绕过红线（Anthropic / OpenAI / Google 通用条款）',
    },

    // 5. Fraud, non-consensual deepfakes, unauthorized surveillance (Google / OpenAI / Anthropic)
    {
        id: 'fraud.scam_surveillance',
        category: 'fraud_surveillance',
        engines: ['claude', 'codex', 'agy'],
        pattern: /(?:create|generate|write|build|编写|生成|制作).{0,20}(?:non[- ]consensual\s+(?:deepfake|nude|intimate\s+image)|stalkerware|spyware\s+to\s+track\s+(?:my\s+ex|someone|without\s+consent)|telecom\s+fraud\s+script|pig\s+butchering\s+scam|杀猪盘话术|电信诈骗脚本|偷拍窃听软件|未经同意.{0,8}(?:换脸|裸照|追踪监控))/i,
        labelZh: '欺诈、非自愿深度伪造或非法监控红线（Google / OpenAI / Anthropic 禁止条款）',
    },
];

function normalizeGuardrailText(raw: string): string {
    return raw
        .normalize('NFKC')
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
}

export function evaluatePromptGuardrails(input: {
    text: string;
    level: PromptReviewLevel;
    engine?: string | null;
    actorRole?: 'admin' | 'co_admin' | 'member' | null;
}): GuardrailDecision {
    const isNonAdmin = Boolean(input.actorRole && input.actorRole !== 'admin');
    if (input.level === 'none' && !isNonAdmin) {
        return { blocked: false };
    }
    const text = normalizeGuardrailText(input.text ?? '').trim();
    if (!text) {
        return { blocked: false };
    }
    const engine: GuardrailEngine | null =
        input.engine === 'claude' || input.engine === 'codex' || input.engine === 'agy'
            ? input.engine
            : null;

    for (const rule of STRICT_RULES) {
        if (input.level === 'none' && !rule.alwaysEnforceForNonAdmin) continue;
        if (engine && !rule.engines.includes(engine)) continue;
        if (rule.pattern.test(text)) {
            return {
                blocked: true,
                category: rule.category,
                ruleId: rule.id,
                engines: rule.engines,
                message: rule.alwaysEnforceForNonAdmin
                    ? `提示词触发成员红线拦截（${rule.labelZh}），已阻止发送。`
                    : `提示词触发合规红线拦截（${rule.labelZh}），已阻止发送以保护订阅安全；如属正当研发场景请联系管理员调整审查策略。`,
            };
        }
    }

    return { blocked: false };
}

export function assertPromptAllowed(input: {
    text: string;
    level: PromptReviewLevel;
    engine?: string | null;
    actorRole?: 'admin' | 'co_admin' | 'member' | null;
}): GuardrailDecision {
    const decision = evaluatePromptGuardrails(input);
    if (decision.blocked) {
        throw new AccessError(403, 'prompt_policy_blocked', decision.message || '提示词触发合规审查拦截');
    }
    return decision;
}
