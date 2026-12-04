import { z } from 'zod';

export const PROMPT_OPTIMIZE_MODES = ['structured', 'concise', 'clarify_first'] as const;
export type PromptOptimizeMode = (typeof PROMPT_OPTIMIZE_MODES)[number];

export const PromptOptimizeInputSchema = z.object({
    text: z.string().trim().min(1).max(8000),
    mode: z.enum(PROMPT_OPTIMIZE_MODES).default('structured'),
    language: z.enum(['zh', 'en']).optional(),
    enabledMcps: z.array(z.string().max(64)).max(32).optional(),
    engine: z.string().max(32).optional(),
}).strict();
export type PromptOptimizeInput = z.infer<typeof PromptOptimizeInputSchema>;

export interface PromptSuggestionItem {
    id: string;
    category: 'quickstart' | 'docs' | 'engineering' | 'product' | 'workflow';
    title: string;
    titleEn: string;
    tip: string;
    tipEn: string;
    prompt: string;
    promptEn: string;
    relatedMcps?: string[];
}

export interface PromptOptimizeResult {
    original: string;
    optimized: string;
    mode: PromptOptimizeMode;
    source: 'llm' | 'builtin';
    improvements: string[];
    tips: string[];
}

const BASE_SUGGESTIONS: readonly PromptSuggestionItem[] = [
    {
        id: 'qs-understand-workspace',
        category: 'quickstart',
        title: '快速摸清当前项目',
        titleEn: 'Understand This Project',
        tip: '刚接手代码库或目录时，让 AI 先读结构再汇报，不瞎改文件。',
        tipEn: 'Ask AI to map the project structure and run flow before editing anything.',
        prompt: '请先只读浏览当前工作目录的结构、核心模块、启动方式和最近改动，用通俗清晰的要点给我做一份 5 分钟上手导览（暂时不要修改任何文件）。',
        promptEn: 'Please read-only inspect this workspace structure, core modules, how to run/test it, and recent changes, then give me a concise 5-minute onboarding guide (do not modify any files yet).',
    },
    {
        id: 'qs-ask-before-doing',
        category: 'quickstart',
        title: '需求还模糊？让 AI 先帮我梳理',
        titleEn: 'Clarify Vague Idea First',
        tip: '说不清楚需求时，让 AI 先提 3 个关键问题，避免答非所问。',
        tipEn: 'Have AI ask 3 focused questions before proposing a plan.',
        prompt: '我想实现一个想法：【在这里用大白话写下你想做什么】。\n请你先不要急着动手，先帮我梳理目标，并列出最关键的 3 个待确认问题；等我回答后再给我分步执行方案。',
        promptEn: 'I want to accomplish the following goal: [describe your idea in plain words].\nBefore taking action, summarize your understanding and ask the 3 most important clarifying questions. Once I answer, propose a step-by-step plan.',
    },
    {
        id: 'qs-daily-summary',
        category: 'quickstart',
        title: '一键汇总今日工作复盘',
        titleEn: 'Summarize Today\'s Work',
        tip: '自动汇总你跨设备的对话与产出，直接生成日报/周报草稿。',
        tipEn: 'Aggregate your cross-machine sessions into a crisp daily recap.',
        prompt: '请调用工作复盘能力，帮我汇总过去 24 小时内我在各设备上的主要进展、已解决的问题、当前卡点和下一步待办，整理成可直接发群的简洁日报。',
        promptEn: 'Please summarize my workspace activity over the past 24 hours across machines—key completed items, open risks/blockers, and prioritized next steps—as a concise daily standup update.',
        relatedMcps: ['lmc'],
    },
    {
        id: 'docs-meeting-notes',
        category: 'docs',
        title: '整理会议纪要与行动项',
        titleEn: 'Turn Notes Into Action Plan',
        tip: '贴入凌乱笔记或聊天记录，自动提炼结论、责任人和截止时间。',
        tipEn: 'Paste rough notes to extract decisions, owners, and deadlines.',
        prompt: '下面是一段原始讨论记录/会议笔记，请你帮我提炼成结构化纪要：\n1. 核心结论（分点列出）\n2. 待办行动项（表格：事项 / 负责人 / 预期时间 / 依赖项）\n3. 尚未拍板的遗留问题\n\n原始内容：\n【粘贴笔记或聊天记录】',
        promptEn: 'Please organize the raw meeting notes below into:\n1. Key Decisions\n2. Action Items table (Task / Owner / Due / Dependencies)\n3. Open Questions\n\nRaw notes:\n[paste notes here]',
    },
    {
        id: 'docs-dingtalk-doc',
        category: 'docs',
        title: '读取/整理钉钉文档要点',
        titleEn: 'Summarize DingTalk Doc',
        tip: '在能力市场配置个人钉钉 MCP 后，可直接读文档并提取重点。',
        tipEn: 'Read and synthesize a DingTalk document once DingTalk MCP is configured.',
        prompt: '请帮我读取这篇钉钉文档：【粘贴钉钉文档链接或标题】，提炼核心业务规则、时间节点和与我相关的待办，并指出文档里描述不清或存在冲突的地方。',
        promptEn: 'Please read this DingTalk document: [paste URL or title], extract the core rules, milestones, and my action items, and flag any ambiguities or contradictions.',
        relatedMcps: ['dingtalk-docs', 'dingtalk-sheets', 'dingtalk-ai-table'],
    },
    {
        id: 'eng-bug-triage',
        category: 'engineering',
        title: '精准排查报错与定位根因',
        titleEn: 'Debug Error & Find Root Cause',
        tip: '贴出报错日志和现象，要求先找根因、给最小修复方案再补测试。',
        tipEn: 'Paste logs and ask for root-cause analysis before patching.',
        prompt: '我遇到了一个异常问题，现象如下：\n- 触发步骤：【简述怎么复现】\n- 报错信息：【粘贴日志或截图说明】\n\n请你先排查并说明根因位置（精确到文件和行号），给出最小安全修复方案，确认后再修改代码并跑验证测试。',
        promptEn: 'I hit an error:\n- Steps to reproduce: [describe steps]\n- Error / logs: [paste logs]\n\nPlease locate the exact root cause (file & line), propose a minimal safe fix, then apply it and verify with a test.',
    },
    {
        id: 'eng-sql-check',
        category: 'engineering',
        title: '安全写 SQL 与性能检查',
        titleEn: 'Write & Review Safe SQL',
        tip: '明确只读查询或索引检查要求，防止误执行写操作或全表慢查。',
        tipEn: 'Draft read-only queries and verify index usage safely.',
        prompt: '我需要查询数据：【描述你要查什么指标/记录，以及涉及的表名】。\n请帮我编写只读 SELECT SQL，说明关联条件与过滤口径，并检查是否走索引、是否存在全表扫描风险（请勿直接执行任何修改/删除语句）。',
        promptEn: 'I need a read-only SQL query for: [describe metric/records and tables].\nDraft a safe SELECT query, explain the join/filter semantics, and verify index usage (do not run any write/delete statements).',
    },
    {
        id: 'eng-code-review',
        category: 'engineering',
        title: '上线前帮我做一次代码审查',
        titleEn: 'Pre-Release Code Review',
        tip: '按 P0/P1/P2 分级抓出鉴权、空值、并发和回归漏洞。',
        tipEn: 'Severity-ranked review catching auth, edge-case, and regression risks.',
        prompt: '请帮我审查当前工作区（或最近一次提交）的代码变更，重点检查权限边界、空值异常、并发竞态、敏感信息泄露与回归风险，按 P0 / P1 / P2 列出问题并给出修复建议。',
        promptEn: 'Please review the current git diff for auth/isolation bugs, null edge cases, race conditions, secret leaks, and regressions. Rank findings by P0 / P1 / P2 with exact file/line fixes.',
    },
    {
        id: 'prod-write-prd',
        category: 'product',
        title: '把想法写成清晰 PRD 需求文档',
        titleEn: 'Draft Structured PRD',
        tip: '包含背景目标、用户角色、业务规则、异常分支和验收用例。',
        tipEn: 'Turn a feature idea into business rules, edge cases, and acceptance criteria.',
        prompt: '请帮我把下面这个需求写成一份给研发和测试可直接落地的产品需求文档（PRD），包含：背景与目标、角色与权限、核心流程、边界/异常规则、验收测试用例。\n\n需求简述：【写下你的产品想法】',
        promptEn: 'Please turn the idea below into an engineering-ready PRD with Goals, Roles & Permissions, Core Flows, Edge Cases, and Acceptance Criteria.\n\nFeature idea: [describe feature]',
    },
    {
        id: 'prod-figma-audit',
        category: 'product',
        title: '对照 Figma 设计稿还原/走查页面',
        titleEn: 'Inspect Figma & Check UI Parity',
        tip: '结合 Figma MCP 读取设计稿尺寸、颜色和组件，减少视觉偏差。',
        tipEn: 'Compare implementation against Figma tokens and layout.',
        prompt: '请结合 Figma 设计稿【粘贴 Figma 链接或节点】，核对当前页面的布局间距、字号字重、暗黑/浅色对比度及移动端适配，列出视觉偏差清单并给出修改方案。',
        promptEn: 'Using Figma frame [paste Figma URL], audit the current page spacing, typography, dark/light contrast, and mobile responsiveness, then list exact fixes.',
        relatedMcps: ['figma'],
    },
];

export function buildPromptSuggestions(opts: {
    enabledMcpNames?: string[];
    activeWorkflows?: Array<{ id: string; name: string; nameEn: string; description: string; descriptionEn: string; slashCommand: string; content: string }>;
}): PromptSuggestionItem[] {
    const enabledSet = new Set(opts.enabledMcpNames ?? []);
    const ranked = [...BASE_SUGGESTIONS].sort((a, b) => {
        const aBoost = a.relatedMcps?.some((m) => enabledSet.has(m)) ? 1 : 0;
        const bBoost = b.relatedMcps?.some((m) => enabledSet.has(m)) ? 1 : 0;
        return bBoost - aBoost;
    });

    const wfSuggestions: PromptSuggestionItem[] = (opts.activeWorkflows ?? []).slice(0, 6).map((wf) => ({
        id: `wf-suggest-${wf.id}`,
        category: 'workflow',
        title: `/${wf.slashCommand} · ${wf.name}`,
        titleEn: `/${wf.slashCommand} · ${wf.nameEn}`,
        tip: wf.description || '能力市场已启用的标准工作流模板',
        tipEn: wf.descriptionEn || 'Enabled Marketplace workflow playbook',
        prompt: wf.content,
        promptEn: wf.content,
    }));

    return [...ranked, ...wfSuggestions];
}

function detectChinese(text: string, hint?: 'zh' | 'en'): boolean {
    if (hint === 'zh') return true;
    if (hint === 'en') return false;
    return /[\u4e00-\u9fff]/.test(text);
}

interface DetectedDomainHints {
    isCodeOrBug: boolean;
    isSqlOrDb: boolean;
    isDocOrWriting: boolean;
    isDesignOrUi: boolean;
    isShortVague: boolean;
    hasConstraints: boolean;
    hasOutputFormat: boolean;
}

function analyzeDraft(text: string): DetectedDomainHints {
    const lower = text.toLowerCase();
    return {
        isCodeOrBug: /(报错|bug|错误|崩溃|修复|代码|函数|接口|api|组件|脚本|部署|构建|测试|error|fix|refactor|test|build|deploy|debug)/i.test(text),
        isSqlOrDb: /(sql|mysql|postgres|数据库|查一下|表|字段|统计|索引|query|database|table)/i.test(lower),
        isDocOrWriting: /(文档|prd|需求|周报|日报|总结|邮件|方案|汇报|钉钉|会议|纪要|ppt|report|summary|doc|email|spec)/i.test(lower),
        isDesignOrUi: /(页面|样式|界面|ui|ux|figma|按钮|弹窗|配色|排版|移动端|布局|layout|css|design|modal)/i.test(lower),
        isShortVague: text.length < 36,
        hasConstraints: /(不要|禁止|仅|只读|必须|限制|注意|边界|约束|do not|don't|must|only|constraint|without)/i.test(text),
        hasOutputFormat: /(表格|分点|步骤|markdown|json|清单|结构|格式|table|bullet|steps|format|checklist)/i.test(text),
    };
}

export function optimizePromptBuiltin(input: PromptOptimizeInput): PromptOptimizeResult {
    const raw = input.text.trim();
    const zh = detectChinese(raw, input.language);
    const hints = analyzeDraft(raw);
    const improvements: string[] = [];
    const tips: string[] = [];

    if (input.mode === 'concise') {
        const cleaned = raw
            .replace(/^(你好|您好|麻烦|请问|帮我|能不能帮我|可以帮我|请帮我|我想让你|希望你|hi|hello|please|can you|could you)\s*[,，:：]?\s*/i, '')
            .replace(/\s+/g, ' ')
            .trim();
        const suffixZh = hints.isCodeOrBug
            ? '先定位关键原因再给最小改动，并说明验证方法。'
            : hints.isSqlOrDb
                ? '仅输出只读查询语句并说明口径与索引影响。'
                : hints.isDocOrWriting
                    ? '按「结论 → 要点 → 待办」直接输出，简洁无废话。'
                    : '直接给出可执行方案与关键结论，无需寒暄。';
        const suffixEn = hints.isCodeOrBug
            ? 'Identify the root cause first, propose a minimal fix, and include verification steps.'
            : hints.isSqlOrDb
                ? 'Provide a read-only query with filter semantics and index notes.'
                : 'Return the direct, actionable result structured with clear bullets.';

        improvements.push(zh ? '去除冗余寒暄词，直奔核心诉求' : 'Removed filler phrasing to focus on the core task');
        improvements.push(zh ? '补充了交付标准，避免模型输出过长跑题' : 'Added crisp delivery criteria to avoid verbose drift');
        tips.push(zh ? '适合目标已经非常明确的日常高频任务。' : 'Best when your requirement is already unambiguous.');

        return {
            original: raw,
            optimized: zh ? `${cleaned}\n\n要求：${suffixZh}` : `${cleaned}\n\nRequirements: ${suffixEn}`,
            mode: input.mode,
            source: 'builtin',
            improvements,
            tips,
        };
    }

    if (input.mode === 'clarify_first') {
        improvements.push(zh ? '加入「先澄清再执行」护栏，防止 AI 盲目假设' : 'Added a clarify-first gate to prevent wrong assumptions');
        improvements.push(zh ? '限定最多提问 3 个高价值问题并附推荐选项' : 'Capped questions at 3 high-impact choices with defaults');
        tips.push(zh ? '新手或需求还不完全清晰时最推荐用这档，能少走 80% 弯路。' : 'Ideal for newcomers or open-ended requests to avoid rework.');

        const optimized = zh
            ? [
                `【我的目标】\n${raw}`,
                '',
                '【协作方式】',
                '1. 请先不要直接修改文件或执行高风险操作。',
                '2. 先用 2–3 句话复述你的理解，并列出最多 3 个最影响方案的关键待确认问题（每题附带你的推荐默认选项）。',
                '3. 等我确认后，再给出清晰的执行步骤并落地验证。',
            ].join('\n')
            : [
                `Goal:\n${raw}`,
                '',
                'How to proceed:',
                '1. Do not edit files or run risky actions yet.',
                '2. Summarize your understanding briefly and ask up to 3 high-impact clarifying questions (with a recommended default for each).',
                '3. Once confirmed, share a concise step-by-step plan and verify the final result.',
            ].join('\n');

        return {
            original: raw,
            optimized,
            mode: input.mode,
            source: 'builtin',
            improvements,
            tips,
        };
    }

    // Default: 'structured' (Recommended for beginners)
    const executionStepsZh: string[] = [];
    const executionStepsEn: string[] = [];

    if (hints.isCodeOrBug) {
        executionStepsZh.push('先检查相关代码与日志确认根因或现状，不要凭猜测修改。');
        executionStepsZh.push('给出最小安全改动，并在完成后执行类型检查/测试验证。');
        executionStepsEn.push('Inspect the relevant code/logs first instead of guessing.');
        executionStepsEn.push('Apply the minimal safe fix and verify with typechecks/tests.');
        improvements.push(zh ? '识别为研发/排障场景，补充「先核查现状 + 改后实测验证」步骤' : 'Added inspect-first and test-verification steps for engineering work');
    } else if (hints.isSqlOrDb) {
        executionStepsZh.push('优先编写只读查询，明确统计口径、时间范围与去重逻辑。');
        executionStepsZh.push('检查索引命中情况与大表扫描风险，未明确授权不执行写入/删除。');
        executionStepsEn.push('Default to read-only queries with explicit filter/dedup semantics.');
        executionStepsEn.push('Check index usage and avoid destructive writes unless explicitly authorized.');
        improvements.push(zh ? '识别为数据/SQL 场景，加入只读安全边界与口径确认' : 'Added read-only safety guardrails and SQL semantics checks');
    } else if (hints.isDesignOrUi) {
        executionStepsZh.push('保持与现有界面设计风格、配色与交互一致，同时兼顾桌面端与移动端。');
        executionStepsZh.push('列出关键视觉改动点，避免文字截断、遮挡或布局跳动。');
        executionStepsEn.push('Match existing design system tokens and verify both desktop and mobile layouts.');
        executionStepsEn.push('Prevent text clipping, overlap, or layout shift.');
        improvements.push(zh ? '识别为界面/设计场景，补充多端适配与视觉一致性约束' : 'Added responsive layout and design-system constraints');
    } else if (hints.isDocOrWriting) {
        executionStepsZh.push('直接按「核心结论 → 分点明细 → 待办/风险」组织内容，语言客观简洁。');
        executionStepsZh.push('如果原始信息存在模糊或缺失，用【待补充】标出而不是自行编造。');
        executionStepsEn.push('Structure the output as Key Takeaways → Details → Action Items / Risks.');
        executionStepsEn.push('Flag missing facts explicitly instead of fabricating details.');
        improvements.push(zh ? '识别为文档/总结场景，补充防编造约束与结构化排版要求' : 'Added anti-hallucination and clear document structure rules');
    } else {
        executionStepsZh.push('先核对必要上下文与前提；若有关键信息缺失，先向我指出再继续。');
        executionStepsZh.push('按步骤执行并给出清晰、可直接使用的最终结果。');
        executionStepsEn.push('Verify key context and assumptions first; flag any missing prerequisites.');
        executionStepsEn.push('Execute step-by-step and deliver a directly usable result.');
        improvements.push(zh ? '将口语化想法拆成「目标 + 执行要求 + 输出格式」标准结构' : 'Structured into clear Goal, Execution Rules, and Output Format');
    }

    if (!hints.hasConstraints) {
        improvements.push(zh ? '补齐安全与防跑偏约束，降低 AI 盲猜概率' : 'Added safety and anti-drift constraints');
    }
    if (!hints.hasOutputFormat) {
        improvements.push(zh ? '明确期望输出结构，回复更易直接复用' : 'Specified clear output formatting for easier reuse');
    }
    if (hints.isShortVague) {
        tips.push(zh ? '你的原话较简短，补充具体对象（如文件名、文档链接或期望受众）效果会更好。' : 'Your draft is brief—adding a concrete target file, doc link, or audience will improve accuracy further.');
    } else {
        tips.push(zh ? '发送前可顺手核对括号里的补充信息，不需要的条目可直接删掉。' : 'Review or trim any optional bracketed details before sending.');
    }

    const contextHintZh = hints.isShortVague
        ? '\n【补充背景（可选，直接删掉或填写真实信息）】\n- 涉及对象/文件/链接：\n- 预期完成时间或特殊限制：'
        : '';
    const contextHintEn = hints.isShortVague
        ? '\nContext (optional — fill in or remove):\n- Target file / doc / link:\n- Constraints or deadline:'
        : '';

    const optimized = zh
        ? [
            `【任务目标】\n${raw}`,
            contextHintZh,
            '\n【执行要求】',
            ...executionStepsZh.map((s, idx) => `${idx + 1}. ${s}`),
            '\n【期望输出】',
            '- 结论先行，分点列出关键改动/产出及下一步建议。',
        ].filter(Boolean).join('\n')
        : [
            `Goal:\n${raw}`,
            contextHintEn,
            '\nExecution Rules:',
            ...executionStepsEn.map((s, idx) => `${idx + 1}. ${s}`),
            '\nExpected Output:',
            '- Lead with the main conclusion, followed by bulleted details and concrete next steps.',
        ].filter(Boolean).join('\n');

    return {
        original: raw,
        optimized,
        mode: input.mode,
        source: 'builtin',
        improvements,
        tips,
    };
}

/**
 * Optional server-configured fast LLM prompt optimizer with instant built-in fallback.
 * Always succeeds quickly even in air-gapped or zero-API-key self-hosted instances.
 */
export async function optimizePrompt(input: PromptOptimizeInput): Promise<PromptOptimizeResult> {
    const apiUrl = process.env.LMC_PROMPT_OPTIMIZER_API_URL?.trim();
    const apiKey = process.env.LMC_PROMPT_OPTIMIZER_API_KEY?.trim();
    const model = process.env.LMC_PROMPT_OPTIMIZER_MODEL?.trim();

    if (apiUrl && apiKey && model) {
        try {
            const zh = detectChinese(input.text, input.language);
            const modeGuide = input.mode === 'concise'
                ? (zh ? '精炼直给：压缩冗余措辞，保留精准目标与必要验收标准' : 'Concise: remove fluff, keep crisp objective and acceptance criteria')
                : input.mode === 'clarify_first'
                    ? (zh ? '先问后做：让 AI 先复述理解并提出最多 3 个高价值澄清问题再动手' : 'Clarify-first: instruct AI to ask up to 3 key questions before acting')
                    : (zh ? '结构清晰：拆分为任务目标、关键约束与期望输出格式，帮助新手一次问到位' : 'Structured: organize into Goal, Constraints, and Expected Output');

            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 8000);
            try {
                const res = await fetch(apiUrl, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${apiKey}`,
                    },
                    body: JSON.stringify({
                        model,
                        temperature: 0.3,
                        response_format: { type: 'json_object' },
                        messages: [
                            {
                                role: 'system',
                                content: `You are an expert AI prompt coach. Rewrite the user's draft prompt into a clearer, higher-yield prompt in the same language (${zh ? 'Chinese' : 'English'}). Never fabricate project facts or credentials. Style: ${modeGuide}. Return strict JSON: {"optimized": string, "improvements": string[], "tips": string[]}.`,
                            },
                            { role: 'user', content: input.text },
                        ],
                    }),
                    signal: controller.signal,
                });
                if (res.ok) {
                    const data = await res.json() as any;
                    const rawContent = data?.choices?.[0]?.message?.content;
                    if (typeof rawContent === 'string') {
                        const parsed = JSON.parse(rawContent);
                        if (typeof parsed?.optimized === 'string' && parsed.optimized.trim().length > 0) {
                            return {
                                original: input.text.trim(),
                                optimized: parsed.optimized.trim(),
                                mode: input.mode,
                                source: 'llm',
                                improvements: Array.isArray(parsed.improvements)
                                    ? parsed.improvements.filter((x: unknown): x is string => typeof x === 'string').slice(0, 5)
                                    : [],
                                tips: Array.isArray(parsed.tips)
                                    ? parsed.tips.filter((x: unknown): x is string => typeof x === 'string').slice(0, 3)
                                    : [],
                            };
                        }
                    }
                }
            } finally {
                clearTimeout(timer);
            }
        } catch {
            // Fall through smoothly to built-in coach.
        }
    }

    return optimizePromptBuiltin(input);
}
