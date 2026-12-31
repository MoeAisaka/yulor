import type { BuiltinCatalogItem } from './types';

function dingTalkService(
    id: string, name: string, nameEn: string, icon: string, description: string, descriptionEn: string,
): BuiltinCatalogItem {
    return {
        id, kind: 'mcp', name, nameEn, description, descriptionEn,
        category: 'collaboration',
        icon,
        docsUrl: 'https://mcp.dingtalk.com/',
        defaultPolicy: 'optional',
        mcp: {
            serverName: id,
            transport: 'http',
            fields: [
                {
                    key: 'url',
                    label: 'MCP 服务地址',
                    labelEn: 'MCP Server URL',
                    placeholder: 'https://mcp-gw.dingtalk.com/server/...',
                    helpText: '在钉钉 MCP 广场为本人账号生成专属 Streamable HTTP 地址（支持引用 ${secret:KEY}）',
                    helpTextEn: 'Personal DingTalk MCP Streamable HTTP endpoint (supports ${secret:KEY})',
                    secret: true,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'authHeader',
                    label: '访问令牌（可选）',
                    labelEn: 'Authorization Token (Optional)',
                    placeholder: '留空或填写 Bearer Token',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
    };
}

/**
 * Curated generic built-in catalog for Yulor Marketplace (MCP + Skills + Workflows).
 * Strictly generic & open-source safe: zero hardcoded internal URLs, tokens, or company secrets.
 */
export const BUILTIN_MARKETPLACE_CATALOG: readonly BuiltinCatalogItem[] = [
    // ── Mandatory Built-in MCPs (Admin-enabled by default) ───────────────────
    {
        id: 'lmc',
        kind: 'mcp',
        name: 'Yulor 平台能力',
        nameEn: 'Yulor Platform',
        description: '默认内置：会话协同、文件发布与分享、多 Worker 编排、审阅队列、定时任务、工作复盘、实时预览、检查点与能力市场调用。',
        descriptionEn: 'Core built-in platform tools: session collaboration, file delivery, multi-worker orchestration, review queue, scheduled routines, reflect recap, live preview, checkpoints, and marketplace.',
        category: 'core',
        icon: 'sparkles-outline',
        defaultPolicy: 'required',
        coreLocked: true,
        mcp: {
            serverName: 'lmc',
            transport: 'builtin',
            fields: [],
        },
    },
    {
        id: 'nowledge-mem',
        kind: 'mcp',
        name: 'Nowledge Mem (nmem)',
        nameEn: 'Nowledge Mem (nmem)',
        description: '默认开启（可自行关闭）：跨会话与跨引擎的持久化个人知识记忆图谱，共享设备按成员自动隔离独立 Space。',
        descriptionEn: 'Default on (can be turned off individually): Cross-session persistent personal memory & knowledge graph with automatic per-member Space isolation on shared devices.',
        category: 'core',
        icon: 'library-outline',
        defaultPolicy: 'default_on',
        mcp: {
            serverName: 'nowledge-mem',
            transport: 'builtin',
            fields: [],
        },
    },
    {
        id: 'yulor-browser',
        kind: 'mcp',
        name: 'Yulor 隔离浏览器',
        nameEn: 'Yulor Isolated Browser',
        description: '默认内置：按成员账号物理隔离的持久化 Chrome 浏览器自动化与实时分屏接管（扫码登录/2FA/验证码），Cookie 与登录态互不串用。',
        descriptionEn: 'Per-member isolated persistent Chrome browser automation with live interactive split-pane handoff and separated profiles/cookies.',
        category: 'core',
        icon: 'globe-outline',
        defaultPolicy: 'required',
        mcp: {
            serverName: 'yulor-browser',
            transport: 'builtin',
            fields: [],
        },
    },
    {
        id: 'yulor-desktop',
        kind: 'mcp',
        name: 'Yulor 桌面操作 (Computer Use)',
        nameEn: 'Yulor Computer Use (Desktop)',
        description: '受宿主机写操作互斥锁保护的跨平台桌面 GUI 自动化能力（macOS / Windows），支持截屏、界面识别、点击、输入、窗口与快捷键控制。因涉及宿主机共享桌面，普通成员需由管理员在「策略管理」设为全员启用或在「成员管理」单独授权后生效。',
        descriptionEn: 'Cross-platform desktop GUI automation (macOS / Windows) protected by a host-level write mutex. Requires admin grant (policy or per-member override) for non-admin members because it accesses the host screen.',
        category: 'core',
        icon: 'desktop-outline',
        defaultPolicy: 'optional',
        requiresAdminGrant: true,
        mcp: {
            serverName: 'yulor-desktop',
            transport: 'builtin',
            fields: [],
        },
    },

    // ── Optional Curated MCP Templates ───────────────────────────────────────
    dingTalkService('dingtalk-docs', '钉钉文档', 'DingTalk Docs', 'document-text-outline',
        '读写钉钉云文档、知识库目录与权限。每位成员独立配置自己的 MCP 地址或由管理员托管，绝不串用他人身份。',
        'Read and edit DingTalk Docs with per-member endpoint/token isolation or admin-managed blind injection.'),
    dingTalkService('dingtalk-todo', '钉钉待办', 'DingTalk To-Do', 'checkbox-outline',
        '查看待办事项，跟进任务进度。', 'Review to-do items and track task progress.'),
    dingTalkService('dingtalk-calendar', '钉钉日历', 'DingTalk Calendar', 'calendar-outline',
        '查看日程与会议安排。', 'Check schedules and upcoming meetings.'),
    dingTalkService('dingtalk-contacts', '钉钉通讯录', 'DingTalk Contacts', 'people-outline',
        '查找授权范围内的同事与部门。', 'Find colleagues and departments in your authorized directory.'),
    dingTalkService('dingtalk-oa-approval', '钉钉 OA 审批', 'DingTalk OA Approval', 'checkmark-done-outline',
        '查看审批单与流程进度。', 'Review approval requests and follow their progress.'),
    dingTalkService('dingtalk-report', '钉钉日志', 'DingTalk Work Reports', 'journal-outline',
        '查看工作日志与团队汇报。', 'Review work logs and team reports.'),
    dingTalkService('dingtalk-group-chat', '钉钉群聊', 'DingTalk Group Chat', 'chatbubbles-outline',
        '在授权范围内使用群聊服务。', 'Work with group chats you have permission to access.'),
    dingTalkService('dingtalk-robot-msg', '钉钉机器人消息', 'DingTalk Bot Messages', 'notifications-outline',
        '通过已授权的钉钉机器人发送通知。', 'Send notifications through an authorized DingTalk bot.'),
    {
        id: 'dingtalk-sheets',
        kind: 'mcp',
        name: '钉钉表格',
        nameEn: 'DingTalk Sheets',
        description: '读写钉钉在线表格、单元格区间、筛选与公式校验，按成员个人身份隔离。',
        descriptionEn: 'Read and update DingTalk Sheets, ranges, filters, and formulas under each member identity.',
        category: 'collaboration',
        icon: 'grid-outline',
        docsUrl: 'https://mcp.dingtalk.com/',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'dingtalk-sheets',
            transport: 'http',
            fields: [
                {
                    key: 'url',
                    label: 'MCP 服务地址',
                    labelEn: 'MCP Server URL',
                    placeholder: 'https://mcp-gw.dingtalk.com/server/...',
                    helpText: '在钉钉 MCP 广场为本人账号生成的钉钉表格专属地址',
                    helpTextEn: 'Personal DingTalk Sheets MCP Streamable HTTP endpoint',
                    secret: true,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'authHeader',
                    label: '访问令牌（可选）',
                    labelEn: 'Authorization Token (Optional)',
                    placeholder: '留空或填写 Bearer Token',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
    },
    {
        id: 'dingtalk-ai-table',
        kind: 'mcp',
        name: '钉钉 AI 表格',
        nameEn: 'DingTalk AI Table',
        description: '查询与维护钉钉 AI 多维表格、视图、仪表盘与自动化工作流。',
        descriptionEn: 'Query and manage DingTalk AI Tables, records, dashboards, and views.',
        category: 'collaboration',
        icon: 'albums-outline',
        docsUrl: 'https://mcp.dingtalk.com/',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'dingtalk-ai-table',
            transport: 'http',
            fields: [
                {
                    key: 'url',
                    label: 'MCP 服务地址',
                    labelEn: 'MCP Server URL',
                    placeholder: 'https://mcp-gw.dingtalk.com/server/...',
                    helpText: '在钉钉 MCP 广场为本人账号生成的 AI 表格专属地址',
                    helpTextEn: 'Personal DingTalk AI Table MCP Streamable HTTP endpoint',
                    secret: true,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'authHeader',
                    label: '访问令牌（可选）',
                    labelEn: 'Authorization Token (Optional)',
                    placeholder: '留空或填写 Bearer Token',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
    },
    {
        id: 'yunxiao',
        kind: 'mcp',
        name: '云效 (Yunxiao)',
        nameEn: 'Yunxiao DevOps',
        description: '连接阿里云效项目协作、需求/缺陷、代码仓、合并请求与测试计划。使用个人或管理员托管的 Access Token。',
        descriptionEn: 'Connect Alibaba Cloud Yunxiao projects, work items, repos, merge requests, and test plans.',
        category: 'engineering',
        icon: 'git-branch-outline',
        docsUrl: 'https://devops.aliyun.com/',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'yunxiao',
            transport: 'stdio',
            command: 'npx',
            args: ['-y', 'alibabacloud-devops-mcp-server', '--toolsets={{toolsets}}'],
            fields: [
                {
                    key: 'token',
                    label: '云效 Access Token',
                    labelEn: 'Yunxiao Access Token',
                    placeholder: 'pt-...',
                    helpText: '在云效个人设置 → 个人访问令牌中创建，或由管理员在成员密钥管理中托管',
                    helpTextEn: 'Create in Yunxiao Personal Access Tokens or provision via Admin Managed Secrets',
                    secret: true,
                    required: true,
                    target: 'env',
                    targetName: 'YUNXIAO_ACCESS_TOKEN',
                },
                {
                    key: 'toolsets',
                    label: '启用工具集',
                    labelEn: 'Enabled Toolsets',
                    defaultValue: 'organization-management,project-management,code-management,test-management',
                    placeholder: 'organization-management,project-management,code-management,test-management',
                    secret: false,
                    required: false,
                    target: 'arg_template',
                },
            ],
        },
    },
    {
        id: 'figma',
        kind: 'mcp',
        name: '个人 Figma（官方 MCP）',
        nameEn: 'Personal Figma (Official MCP)',
        description: '连接个人 Figma 官方远程 MCP（mcp.figma.com）；注意官方动态 OAuth 注册目前仅对白名单客户端开放（第三方网页平台可能返回 403），团队内设计稿读写优先推荐使用团队 Figma 服务。',
        descriptionEn: 'Connect your personal Figma account via official mcp.figma.com; note that Figma currently allowlists dynamic OAuth registration to approved clients (third-party web platforms may receive 403). For team files, use Team Figma services.',
        category: 'design',
        icon: 'color-palette-outline',
        docsUrl: 'https://www.figma.com/developers/api',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'figma',
            transport: 'http',
            url: 'https://mcp.figma.com/mcp',
            fields: [
                {
                    key: 'url',
                    label: 'MCP 服务地址',
                    labelEn: 'MCP Server URL',
                    defaultValue: 'https://mcp.figma.com/mcp',
                    placeholder: 'https://mcp.figma.com/mcp',
                    secret: false,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'token',
                    label: '个人 Figma Access Token（可选）',
                    labelEn: 'Personal Figma Access Token (Optional)',
                    placeholder: 'figd_...',
                    helpText: '使用个人 Figma PAT 或留空走远程 OAuth',
                    helpTextEn: 'Personal Figma access token (or leave blank for remote OAuth)',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'X-Figma-Token',
                },
            ],
        },
    },
    {
        id: 'github',
        kind: 'mcp',
        name: 'GitHub',
        nameEn: 'GitHub',
        description: '查询和协作 GitHub 仓库、Issue、Pull Request 与代码搜索，使用个人 PAT 或管理员托管密钥。',
        descriptionEn: 'Interact with GitHub repositories, issues, pull requests, and code search.',
        category: 'engineering',
        icon: 'logo-github',
        docsUrl: 'https://github.com/settings/tokens',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'github',
            transport: 'http',
            url: 'https://api.githubcopilot.com/mcp/',
            fields: [
                {
                    key: 'url',
                    label: 'MCP 服务地址',
                    labelEn: 'MCP Server URL',
                    defaultValue: 'https://api.githubcopilot.com/mcp/',
                    placeholder: 'https://api.githubcopilot.com/mcp/',
                    secret: false,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'token',
                    label: 'GitHub Personal Access Token',
                    labelEn: 'GitHub Personal Access Token',
                    placeholder: 'ghp_... / github_pat_...',
                    helpText: '通过 Authorization Bearer 头注入，由代理盲注不暴露明文',
                    helpTextEn: 'Injected via Authorization Bearer header',
                    secret: true,
                    required: true,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
    },
    {
        id: 'context7',
        kind: 'mcp',
        name: 'Context7 文档查询',
        nameEn: 'Context7 Docs',
        description: '实时拉取开源框架与 SDK 最新官方文档和代码示例，避免模型记忆过时 API。',
        descriptionEn: 'Fetch up-to-date library documentation and version-accurate code examples.',
        category: 'docs',
        icon: 'book-outline',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'context7',
            transport: 'http',
            url: 'https://mcp.context7.com/mcp',
            fields: [
                {
                    key: 'url',
                    label: 'MCP 服务地址',
                    labelEn: 'MCP Server URL',
                    defaultValue: 'https://mcp.context7.com/mcp',
                    secret: false,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'apiKey',
                    label: 'Context7 API Key（可选）',
                    labelEn: 'Context7 API Key (Optional)',
                    placeholder: 'ctx7sk-...',
                    helpText: '免费额度可留空，填写后提升速率上限',
                    helpTextEn: 'Optional for higher rate limits',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'CONTEXT7_API_KEY',
                },
            ],
        },
    },
    {
        id: 'fetch',
        kind: 'mcp',
        name: 'Fetch 网页抓取',
        nameEn: 'Web Fetch',
        description: '轻量抓取公开网页并转换为干净的 Markdown 供 Agent 阅读，无需密钥开箱即用。',
        descriptionEn: 'Fetch public web pages and convert them into clean Markdown without credentials.',
        category: 'docs',
        icon: 'cloud-download-outline',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'fetch',
            transport: 'stdio',
            command: 'npx',
            args: ['-y', '@modelcontextprotocol/server-fetch'],
            fields: [],
        },
    },
    {
        id: 'sql-readonly',
        kind: 'mcp',
        name: '只读 SQL 数据查询',
        nameEn: 'Read-Only SQL (MySQL / PostgreSQL)',
        description: '内置只读 MySQL / PostgreSQL 直连引擎，同时兼容企业只读 SQL MCP 网关。填入 mysql://、postgresql:// 连接串（或 ${secret:DB_RO}）或 https://.../mcp 网关地址，即在宿主机内存中零明文执行查表、表结构检查与只读 SELECT / EXPLAIN。',
        descriptionEn: 'Built-in read-only MySQL & PostgreSQL direct connector (also compatible with HTTP SQL MCP gateways). Provide a mysql:// or postgresql:// DSN (or ${secret:DB_RO}) or an https://.../mcp gateway URL for zero-plaintext host-side schema inspection and read-only queries.',
        category: 'engineering',
        icon: 'server-outline',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'sql-readonly',
            transport: 'http',
            fields: [
                {
                    key: 'url',
                    label: '数据库连接串或 SQL MCP 地址',
                    labelEn: 'Database DSN or SQL MCP URL',
                    placeholder: 'mysql://ro:pass@host:3306/db、postgresql://... 或 https://.../mcp',
                    helpText: '支持直连 MySQL (mysql://) / PostgreSQL (postgresql://)、引用管理员托管密钥 ${secret:DB_RO}，或填写只读 SQL MCP 网关 https://.../mcp',
                    helpTextEn: 'Supports direct mysql:// / postgresql:// DSN, ${secret:DB_RO}, or an https://.../mcp gateway URL',
                    secret: true,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'token',
                    label: '网关访问令牌（仅 HTTP 网关可选）',
                    labelEn: 'Gateway Access Token (HTTP Only, Optional)',
                    placeholder: '直连数据库请留空；HTTP 网关可填 ${secret:SQL_MCP_TOKEN}',
                    helpText: '直连 mysql:// 或 postgresql:// 时留空即可；仅用于 HTTP MCP 网关的 Authorization Bearer 盲注',
                    helpTextEn: 'Leave blank for direct mysql:// or postgresql:// DSN; only used as Bearer token for HTTP MCP gateways',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
    },
    {
        id: 'sentry',
        kind: 'mcp',
        name: 'Sentry 错误监控',
        nameEn: 'Sentry Monitoring',
        description: '查询线上异常堆栈、Issue 影响面、Release 回归与性能追踪，加速研发与测试根因定位。',
        descriptionEn: 'Inspect production issues, stack traces, release regressions, and performance traces in Sentry.',
        category: 'engineering',
        icon: 'pulse-outline',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'sentry',
            transport: 'http',
            url: 'https://mcp.sentry.dev/mcp',
            fields: [
                {
                    key: 'url',
                    label: 'Sentry MCP 地址',
                    labelEn: 'Sentry MCP URL',
                    defaultValue: 'https://mcp.sentry.dev/mcp',
                    placeholder: 'https://mcp.sentry.dev/mcp',
                    secret: false,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'token',
                    label: 'Sentry Auth Token（可选）',
                    labelEn: 'Sentry Auth Token (Optional)',
                    placeholder: 'sntrys_... 或 ${secret:SENTRY_TOKEN}',
                    helpText: '支持个人只读 Token 或管理员托管密钥；自托管 Sentry 可替换为私有网关地址',
                    helpTextEn: 'Personal read-only token or Admin Managed Secret',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
    },
    {
        id: 'playwright-e2e',
        kind: 'mcp',
        name: 'Playwright 自动化测试',
        nameEn: 'Playwright E2E',
        description: '微软官方 Playwright MCP：支持跨页面端到端断言、表单/弹窗自动化回归与多视口验证，零密钥开箱即用。',
        descriptionEn: 'Official Microsoft Playwright MCP for multi-step E2E testing, assertions, and cross-viewport verification.',
        category: 'qa',
        icon: 'flask-outline',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'playwright-e2e',
            transport: 'stdio',
            command: 'npx',
            args: ['-y', '@playwright/mcp@latest'],
            fields: [],
        },
    },
    {
        id: 'apifox-openapi',
        kind: 'mcp',
        name: 'Apifox / OpenAPI 接口契约',
        nameEn: 'Apifox / OpenAPI',
        description: '读取 Apifox 或 OpenAPI/Swagger 权威接口文档、字段模型与错误码，支撑研发联调、Mock 生成与测试接口回归。',
        descriptionEn: 'Read authoritative Apifox or OpenAPI/Swagger schemas, endpoints, and error codes for R&D and QA.',
        category: 'qa',
        icon: 'code-working-outline',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'apifox-openapi',
            transport: 'http',
            fields: [
                {
                    key: 'url',
                    label: 'OpenAPI / Apifox MCP 地址',
                    labelEn: 'OpenAPI / Apifox MCP URL',
                    placeholder: 'https://api-docs-mcp.example.com/mcp',
                    helpText: '填写团队 Apifox MCP 或 OpenAPI MCP 端点（支持 ${secret:APIFOX_MCP_URL}）',
                    helpTextEn: 'Team Apifox or OpenAPI MCP endpoint URL',
                    secret: true,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'token',
                    label: '访问令牌（可选）',
                    labelEn: 'Access Token (Optional)',
                    placeholder: 'APS-... 或 ${secret:APIFOX_TOKEN}',
                    secret: true,
                    required: false,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
    },
    {
        id: 'image-gen',
        kind: 'mcp',
        name: 'AI 生图与素材创作',
        nameEn: 'AI Image Generation',
        description: '连接团队生图 MCP 网关，供运营与产品生成活动首图、社媒配图、产品概念图并直达下载分享。',
        descriptionEn: 'Connect an image generation MCP gateway for campaign banners, social visuals, and product concept art.',
        category: 'operations',
        icon: 'image-outline',
        defaultPolicy: 'optional',
        mcp: {
            serverName: 'image-gen',
            transport: 'http',
            fields: [
                {
                    key: 'url',
                    label: '生图 MCP 服务地址',
                    labelEn: 'Image Gen MCP URL',
                    placeholder: 'https://image-mcp.example.com/mcp',
                    helpText: '填写团队图像生成 MCP 服务地址（支持 ${secret:IMAGE_MCP_URL}）',
                    helpTextEn: 'Image generation MCP server URL',
                    secret: true,
                    required: true,
                    target: 'url',
                },
                {
                    key: 'apiKey',
                    label: 'API Key',
                    labelEn: 'API Key',
                    placeholder: 'sk-... 或 ${secret:IMAGE_API_KEY}',
                    secret: true,
                    required: true,
                    target: 'header',
                    targetName: 'Authorization',
                    valuePrefix: 'Bearer ',
                },
            ],
        },
    },

    // ── Curated Skills (SKILL.md instruction packages) ───────────────────────
    {
        id: 'skill-memory-continuity',
        kind: 'skill',
        name: '记忆检索与沉淀',
        nameEn: 'Memory Continuity',
        description: '默认内置：在继续任务、跨设备切换或处理非平凡决策前先检索 Nowledge Mem，完成后沉淀可复用结论。',
        descriptionEn: 'Recall relevant prior decisions from Nowledge Mem before continuing work, and save verified reusable outcomes.',
        category: 'productivity',
        icon: 'bookmark-outline',
        defaultPolicy: 'required',
        skill: {
            slug: 'memory-continuity',
            tags: ['memory', 'nmem', 'handoff'],
            content: `---
name: memory-continuity
description: Restore task context from Nowledge Mem on continuation, prior decisions, or non-trivial problem solving, and save focused verified outcomes afterward.
---

# Memory Continuity

1. Before starting a continuation task or referencing earlier work, call \`memory_search\` (and \`thread_search\` when needed) to restore verified context.
2. Never assume unverified memory overrides live code or files—verify critical paths against current files.
3. After completing a meaningful verified milestone or architectural decision, save a concise, secret-free summary via \`memory_add\`.
4. Never store raw passwords, API keys, or private tokens in memory.`,
        },
    },
    {
        id: 'skill-verification-discipline',
        kind: 'skill',
        name: '交付前实证核验',
        nameEn: 'Verification Discipline',
        description: '默认内置：声称完成、修复或发布前，必须执行对应的构建、测试或端到端实测并基于真实输出下结论。',
        descriptionEn: 'Require fresh build, test, or live verification evidence before making completion claims.',
        category: 'engineering',
        icon: 'shield-checkmark-outline',
        defaultPolicy: 'required',
        skill: {
            slug: 'verification-discipline',
            tags: ['qa', 'verification', 'testing'],
            content: `---
name: verification-discipline
description: Verify completion claims with fresh command, test, or live-runtime evidence before reporting done.
---

# Verification Before Completion

1. Identify the concrete acceptance check for the change (typecheck, unit/integration tests, live endpoint/browser verification).
2. Run the check fresh after the final edit and inspect the full exit code and output.
3. Report exact pass/fail evidence and any remaining unverified scope honestly; never extrapolate from stale runs.`,
        },
    },
    {
        id: 'skill-brainstorming',
        kind: 'skill',
        name: '需求澄清与方案探索',
        nameEn: 'Brainstorming',
        description: '动手实现较大功能或架构变更前，先收敛关键设计权衡与边界，避免返工。',
        descriptionEn: 'Clarify open design decisions, trade-offs, and scope boundaries before building non-trivial features.',
        category: 'product',
        icon: 'bulb-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'brainstorming',
            tags: ['design', 'architecture', 'discovery'],
            content: `---
name: brainstorming
description: Resolve significant open design choices and trade-offs before implementing a new feature or architectural change.
---

# Brainstorming & Design Alignment

1. Inspect the existing codebase and constraints first so questions are grounded in reality.
2. Identify only the unresolved choices that materially change the architecture or user experience.
3. Present 2–3 concrete options with clear trade-offs and a recommended default.
4. Once aligned, move straight into planning and implementation.`,
        },
    },
    {
        id: 'skill-product-prd',
        kind: 'skill',
        name: '产品需求文档 (PRD)',
        nameEn: 'Product PRD',
        description: '面向研发团队撰写、审阅或完善 PRD，覆盖业务目标、规则矩阵、交互说明与验收用例。',
        descriptionEn: 'Author or review structured Product Requirements Documents with business rules, UX flows, and acceptance cases.',
        category: 'product',
        icon: 'document-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'product-prd',
            tags: ['prd', 'product', 'requirements'],
            content: `---
name: product-prd
description: Draft, revise, or review Product Requirements Documents for engineering teams with clear business rules, edge cases, and acceptance criteria.
---

# Product PRD Authoring

Structure every PRD with:
1. **Background & Goal**: measurable objective and explicit non-goals.
2. **User Roles & Permissions**: who can view, configure, lock, or revoke.
3. **Core Flows & Business Rules**: state transitions, error states, and edge cases.
4. **Acceptance Criteria**: testable pass/fail scenarios mapped to requirement IDs.`,
        },
    },
    {
        id: 'skill-agent-spec',
        kind: 'skill',
        name: 'AI 研发规格拆解',
        nameEn: 'Agent Spec',
        description: '将产品需求转化为 AI 编程 Agent 可直接执行的工程规格、接口契约、任务拆分与验收映射。',
        descriptionEn: 'Convert product requirements into executable engineering specs, interface contracts, and verification mappings for AI coding agents.',
        category: 'engineering',
        icon: 'construct-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'agent-spec',
            tags: ['spec', 'engineering', 'tasks'],
            content: `---
name: agent-spec
description: Transform product requirements into concrete engineering specifications, file boundaries, API contracts, and acceptance checks for AI implementation.
---

# Agent Engineering Spec

1. Preserve source requirement IDs and explicit non-goals.
2. Specify exact data schemas, API routes, error codes, and security invariants.
3. Split implementation into independently verifiable deliverables with explicit test commands.`,
        },
    },
    {
        id: 'skill-writing-plans',
        kind: 'skill',
        name: '实施规划与分步验收',
        nameEn: 'Writing Plans',
        description: '针对有依赖顺序或高风险的改动，制定最小可行分步实施与回滚计划。',
        descriptionEn: 'Plan multi-step changes with explicit dependencies, risks, verification checks, and rollback points.',
        category: 'engineering',
        icon: 'list-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'writing-plans',
            tags: ['planning', 'execution'],
            content: `---
name: writing-plans
description: Produce concise step-by-step execution plans with dependencies, invariants, acceptance checks, and rollback boundaries.
---

# Implementation Planning

1. List affected components, non-obvious constraints, and rollback boundaries.
2. Order deliverables so each stage compiles and passes targeted tests before moving to the next.
3. Keep plans concise—focus on contracts and verification rather than pasting full code.`,
        },
    },
    {
        id: 'skill-code-review',
        kind: 'skill',
        name: '独立代码评审',
        nameEn: 'Code Review',
        description: '按 P0/P1/P2 严重度审查代码改动，聚焦安全边界、权限校验、并发竞态与回归风险。',
        descriptionEn: 'Perform severity-ranked code reviews focused on security boundaries, correctness, races, and regressions.',
        category: 'engineering',
        icon: 'eye-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'code-review',
            tags: ['review', 'security', 'quality'],
            content: `---
name: code-review
description: Review code changes rigorously by severity (P0/P1/P2) covering auth/isolation, edge cases, data integrity, and test coverage.
---

# Code Review Checklist

1. **Security & Isolation**: auth checks, privilege escalation, secret leakage, path traversal, injection.
2. **Correctness & Edge Cases**: null/empty inputs, race conditions, idempotency, error handling.
3. **Maintainability & Tests**: clear contracts and targeted regression tests.
4. Classify findings into P0 (blocker), P1 (major), P2 (minor) with exact file/line references.`,
        },
    },
    {
        id: 'skill-ui-ux-design',
        kind: 'skill',
        name: 'UI/UX 设计规范',
        nameEn: 'UI/UX Design',
        description: '指导新建页面、弹窗与视觉改版的层级、排版、留白、无障碍对比度与桌面/移动端响应式体验。',
        descriptionEn: 'Apply crisp visual hierarchy, spacing, responsive layout, contrast, and interaction polish for web and mobile UIs.',
        category: 'design',
        icon: 'layers-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'ui-ux-design',
            tags: ['ui', 'ux', 'design-system'],
            content: `---
name: ui-ux-design
description: Guide visual hierarchy, typography, spacing, dark/light contrast, and responsive layouts across desktop and mobile views.
---

# UI/UX Design Standards

1. Respect the existing design system tokens, surface borders, elevation, and typography.
2. Keep primary actions obvious, group secondary settings cleanly, and avoid cramped icon-only clutter.
3. Verify both desktop wide layouts and narrow mobile breakpoints with zero text clipping or overlap.`,
        },
    },
    {
        id: 'skill-office-deliverables',
        kind: 'skill',
        name: '办公文档与图表交付（Excel / Word / PPT / PDF）',
        nameEn: 'Office Deliverables (Excel / Word / PPT / PDF)',
        description: '面向产品、运营与测试：规范产出带公式与排版的高质量 Excel/Word/PPT/PDF 及图表文件，并通过 publish_file 直达交付。',
        descriptionEn: 'Produce polished Excel, Word, PowerPoint, PDF, and diagram deliverables and deliver them directly via publish_file.',
        category: 'product',
        icon: 'document-attach-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'office-deliverables',
            tags: ['excel', 'word', 'ppt', 'pdf', 'deliverables'],
            content: `---
name: office-deliverables
description: Generate clean, presentation-ready Excel (.xlsx), Word (.docx), PowerPoint (.pptx), PDF, and chart deliverables and publish them via publish_file.
---

# Office Deliverables Standard

1. **Spreadsheets (.xlsx)**: Use clear sheet tabs (Summary + Raw Data), freeze header rows, format percentages/currencies, and prefer live Excel formulas (\`SUM\`, \`AVERAGE\`, WoW/MoM ratios) over hardcoded totals.
2. **Documents & Decks (.docx / .pptx / .pdf)**: Lead with an executive summary, keep tables concise, embed legible charts/diagrams, and ensure CJK fonts render cleanly without missing glyphs.
3. **Interactive Previews**: For quick alignment before exporting static files, offer an \`lmc-ui\` interactive chart/table panel alongside the exported artifact.
4. **Delivery**: Always deliver finished files using \`publish_file\` (never raw host filesystem paths) and report filename, sheet/slide summary, and key caveats.`,
        },
    },
    {
        id: 'skill-ops-analytics',
        kind: 'skill',
        name: '运营数据分析与增长复盘',
        nameEn: 'Operations Analytics & Growth Retro',
        description: '面向运营与产品：规范数据清洗、漏斗与留存拆解、同比/环比异常归因、活动 ROI 复盘与可视化看板产出。',
        descriptionEn: 'Perform rigorous funnel, retention, WoW/MoM anomaly attribution, campaign ROI retrospectives, and visual dashboards.',
        category: 'operations',
        icon: 'bar-chart-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'ops-analytics',
            tags: ['operations', 'analytics', 'growth', 'reporting'],
            content: `---
name: ops-analytics
description: Structure operational metrics analysis, funnel/cohort breakdowns, anomaly attribution, campaign ROI retrospectives, and multi-channel copy adaptation.
---

# Operations Analytics & Retrospective

1. **Lock Metric Definitions First**: Always state time window, denominator/numerator, deduplication rule (UV vs PV), and data source before comparing periods.
2. **Decompose Changes**: Break top-line fluctuations into Traffic × Conversion × AOV/Retention (or channel/segment slices) rather than stopping at surface deltas.
3. **Actionable Output**: Pair every anomaly with likely drivers, confidence level, and 2–3 concrete next experiments. Render charts in \`lmc-ui\` and export \`.xlsx\` via \`publish_file\` when tabular handoff is needed.
4. **Compliance & Tone**: Avoid unverified superlatives or absolute claims in external marketing copy.
5. **Verification & Reproducible Pack**: Whenever real queries or data tables back the analysis, end the reply with a concise "数据查询说明 / Data Query Notes" (sources, layers, time window, cross-layer delta, and any permission/coverage gaps) and deliver both a full verification report (\`.md\`) and runnable verification SQL (\`.sql\`, plus scripts if Python/CSV processing was used) via \`publish_file\`.`,
        },
    },
    {
        id: 'skill-qa-testing',
        kind: 'skill',
        name: '测试用例设计与全链路质量验证',
        nameEn: 'QA Test Design & E2E Verification',
        description: '面向测试与研发：覆盖等价类/边界值/并发/越权用例设计、接口契约回归、浏览器 Console/Network 抓包取证与云效用例同步。',
        descriptionEn: 'Design equivalence/boundary/security test cases, run API & real-browser diagnostics, and sync results with Yunxiao Test Management.',
        category: 'qa',
        icon: 'medkit-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'qa-testing',
            tags: ['qa', 'testing', 'e2e', 'testcases', 'yunxiao'],
            content: `---
name: qa-testing
description: Design comprehensive test matrices (happy path, boundary, concurrency, auth/IDOR) and execute real-browser / API verification with concrete diagnostics.
---

# QA Test Design & Verification

1. **Test Matrix Coverage**: Cover (a) primary user journeys, (b) empty/null/max-length/invalid inputs, (c) role & tenant permission negative cases (unauthorized/cross-account), and (d) retry/idempotency/concurrency edge cases.
2. **Real-Browser Diagnostics**: When verifying web flows, use \`yulor-browser\` together with \`browser_inspect_diagnostics\` to assert zero uncaught Console Errors, zero unexpected 4xx/5xx API responses, and acceptable latency.
3. **Bug Report Evidence**: Every defect must include environment, account role, exact repro steps, actual vs expected behavior, failed request URL/status, and screenshot or trace evidence.
4. **Test Management Sync**: When \`yunxiao\` MCP is enabled, offer to create structured test cases via \`create_testcase\` and record outcomes in test plans.`,
        },
    },
    {
        id: 'skill-api-contract',
        kind: 'skill',
        name: 'OpenAPI 接口契约与前后端联调',
        nameEn: 'OpenAPI Contract & Integration',
        description: '面向研发、测试与产品：基于 OpenAPI/Apifox 契约对齐请求/响应 Schema、状态码、分页与向后兼容性，减少联调返工。',
        descriptionEn: 'Align request/response schemas, status codes, pagination, and backward compatibility from authoritative OpenAPI/Apifox specs.',
        category: 'engineering',
        icon: 'git-compare-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'api-contract',
            tags: ['openapi', 'apifox', 'api', 'contract'],
            content: `---
name: api-contract
description: Verify API request/response contracts, error codes, auth headers, and backward compatibility across frontend, backend, and QA.
---

# API Contract Discipline

1. Read the authoritative OpenAPI/Apifox spec before inventing field names, enum values, or error structures.
2. Document breaking vs additive changes explicitly; never silently rename or tighten required fields used by live clients.
3. Verify concrete status codes (200/400/401/403/404/409/429) and generate contract regression assertions for QA.`,
        },
    },
    {
        id: 'skill-workplace-report-coach',
        kind: 'skill',
        name: '高阶职场汇报与述职表达',
        nameEn: 'Executive Reporting & Pitch Coach',
        description: '按需开启：用「开场抓人→背景→数据论证→案例佐证→金句升华」五步骨架与“现象升华方法论”心法，把流水账打磨为高信息密度汇报、述职与方案。',
        descriptionEn: 'Transform raw activity logs into executive-ready updates, pitches, and reviews using a 5-step narrative spine and strict anti-fluff guardrails.',
        category: 'product',
        icon: 'megaphone-outline',
        defaultPolicy: 'optional',
        skill: {
            slug: 'workplace-report-coach',
            tags: ['reporting', 'presentation', 'review', 'communication'],
            content: `---
name: workplace-report-coach
description: Turn raw work logs, project updates, or review drafts into crisp executive reports, pitches, and annual reviews with structured narrative and zero fabricated data.
---

# 高阶职场汇报与述职表达

## 核心心法
- **从“做了什么”跃迁到“沉淀出什么规律”**：不写流水账，先提炼结果背后的因果与可复用方法论，帮听众快速看到业务价值与下一步决策点。
- **以终为始**：每一页、每一段都围绕“希望听众记住什么结论 / 拍什么板”展开，删除与目标无关的过程细节。

## 五步高阶汇报骨架
1. **开场抓人（先给结论与反差）**：第一屏直接亮出核心结果、关键变化或直击业务的痛点，不绕弯子。
2. **问题背景（说明为什么值得做）**：用 2–3 句话交代当时面临的业务卡点、机会窗口或成本压力，让听众迅速代入。
3. **数据量化论证（附体感换算）**：给出核心指标的前后对比与口径；将抽象数字换成有体感的具体参照（例如“单次排查从 40 分钟降到 3 分钟”）。
4. **典型案例佐证（讲清转折动作）**：挑 1–2 个代表性场景，交代“遇到什么卡点 → 做了什么关键取舍 → 产生什么结果”，让结论立住。
5. **金句升华与下一步（沉淀可复制经验）**：把本次经验浓缩为 1–2 条可推广到团队/后续项目的原则或 SOP，并列出明确的后续节奏与所需支持。

## 三条反注水硬约束
1. **先问后写定对象与场景**：如果用户未说明汇报对象（直属上级 / 跨部门 / 高管 / 晋升评委）或汇报目标（同步进度 / 申请资源 / 复盘述职），先用 1–3 个简短问题对齐再动笔。
2. **事实与预估硬隔离**：严禁编造数据、虚构指标或夸大个人归因；原始素材缺失的数据一律用 \`[待补充：具体指标/口径]\` 显式占位，区分「已验证事实」与「预期估算」。
3. **去黑话、讲人话**：禁用空泛堆砌词（如“赋能/抓手/闭环/组合拳/全面提升/降维打击”），改用具体动作、客观数据与克制结论；按需同时提供「完整汇报稿 + 3 分钟口播提纲 + PPT 分页骨架」。`,
        },
    },

    // ── Curated Workflows (Slash-invocable multi-step playbooks) ─────────────
    {
        id: 'wf-daily-recap',
        kind: 'workflow',
        name: '工作复盘日报',
        nameEn: 'Daily Work Recap',
        description: '默认内置：汇总过去 24 小时跨设备与跨引擎会话进展、关键决策、消耗概览与明日待办。',
        descriptionEn: 'Summarize cross-machine work progress, key decisions, usage, and next actions for the past 24 hours.',
        category: 'productivity',
        icon: 'today-outline',
        defaultPolicy: 'required',
        workflow: {
            slug: 'daily-recap',
            slashCommand: 'daily-recap',
            requiredMcps: ['lmc'],
            requiredSkills: ['memory-continuity'],
            inputs: [
                {
                    key: 'hours',
                    label: '回溯小时数',
                    labelEn: 'Lookback Hours',
                    defaultValue: '24',
                    placeholder: '24',
                    required: false,
                },
                {
                    key: 'focus',
                    label: '重点关注主题（可选）',
                    labelEn: 'Focus Area (Optional)',
                    placeholder: '例如：发布进度、客户需求、代码重构',
                    required: false,
                },
            ],
            content: `请执行「工作复盘日报」工作流：
1. 调用 \`lmc\` 的 \`get_workspace_recap\`（hours={{hours}}）和 \`get_reflect_recap\` 汇总最近 {{hours}} 小时跨设备/跨引擎的活跃会话与产出。
2. 如指定了重点关注主题（{{focus}}），优先围绕该主题提炼核心进展与阻塞项。
3. 按以下结构输出精炼复盘：
   - **核心已完成事项**（附关键产出或提交）
   - **进行中与风险项**（明确卡点或待拍板问题）
   - **下一步行动清单**（按优先级排序）
4. 如有值得长期沉淀的决策，询问或直接调用 \`memory_add\` 记录。`,
        },
    },
    {
        id: 'wf-code-review',
        kind: 'workflow',
        name: '变更独立审查',
        nameEn: 'Code Review Workflow',
        description: '对当前工作区或指定提交执行安全、边界、权限与测试覆盖的深度审查，输出 P0/P1/P2 清单。',
        descriptionEn: 'Run a thorough security, edge-case, and regression review on current changes or a target diff.',
        category: 'engineering',
        icon: 'git-pull-request-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'code-review',
            slashCommand: 'code-review',
            requiredMcps: [],
            requiredSkills: ['code-review', 'verification-discipline'],
            inputs: [
                {
                    key: 'target',
                    label: '审查范围（分支 / Commit / 目录）',
                    labelEn: 'Review Target',
                    defaultValue: '当前未提交变更 (git diff)',
                    placeholder: 'HEAD~1..HEAD 或某个模块路径',
                    required: false,
                },
            ],
            content: `请执行「变更独立审查」工作流，审查目标：{{target}}。
1. 检查目标范围内的完整 diff 与相关调用链，不要只看局部改动。
2. 重点核查：鉴权与隔离边界、密钥/敏感信息泄露风险、空值与并发竞态、错误处理、兼容性与测试覆盖。
3. 运行相关静态检查与测试验证现状。
4. 按 **P0（阻断）/ P1（高风险）/ P2（建议优化）** 输出结构化评审报告，每条给出准确文件路径、行号与修复建议；若无 P0/P1 明确给出 \`ACCEPTED\` 结论。`,
        },
    },
    {
        id: 'wf-prd-to-spec',
        kind: 'workflow',
        name: 'PRD 转研发规格',
        nameEn: 'PRD to Agent Spec',
        description: '将业务需求或 PRD 拆解为可执行的数据模型、API 契约、前后端改动清单与验收测试用例。',
        descriptionEn: 'Break down a PRD or feature request into schemas, API contracts, file plan, and acceptance tests.',
        category: 'product',
        icon: 'swap-horizontal-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'prd-to-spec',
            slashCommand: 'prd-to-spec',
            requiredMcps: [],
            requiredSkills: ['agent-spec', 'writing-plans'],
            inputs: [
                {
                    key: 'prd_summary',
                    label: '需求描述或文档链接',
                    labelEn: 'PRD Summary or Link',
                    placeholder: '粘贴核心需求或钉钉/云效文档链接',
                    required: true,
                },
            ],
            content: `请执行「PRD 转研发规格」工作流，输入需求：
{{prd_summary}}

请按步骤输出：
1. **核心需求编号与范围边界**（保留原需求 ID，明确非目标）。
2. **数据模型与 API 契约**（字段、校验规则、权限与错误码）。
3. **代码模块拆分与依赖顺序**（结合当前仓库实际目录）。
4. **验收矩阵与回归检查项**（单元测试 + 集成/浏览器验证场景）。`,
        },
    },
    {
        id: 'wf-bug-triage',
        kind: 'workflow',
        name: '故障定位与根因排查',
        nameEn: 'Bug Triage & Root Cause',
        description: '系统化复现异常现象、定位根因代码链路、给出最小安全修复方案与防回归测试。',
        descriptionEn: 'Reproduce an issue, isolate the exact root cause, propose a minimal safe fix, and add a regression test.',
        category: 'engineering',
        icon: 'bug-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'bug-triage',
            slashCommand: 'bug-triage',
            requiredMcps: [],
            requiredSkills: ['verification-discipline'],
            inputs: [
                {
                    key: 'symptom',
                    label: '故障现象 / 报错信息',
                    labelEn: 'Symptom / Error Log',
                    placeholder: '粘贴报错日志、复现步骤或异常截图说明',
                    required: true,
                },
            ],
            content: `请执行「故障定位与根因排查」工作流，现象描述：
{{symptom}}

执行步骤：
1. 收集上下文与日志，先复现或精准定位触发链路（不要盲猜直接改代码）。
2. 明确指出**直接触发点**与**根本原因**，排查是否存在同类受影响路径。
3. 给出最小安全修复改动，并补充能够稳定拦截该问题的回归测试。
4. 实跑验证修复生效后汇总根因、改动文件与验证结果。`,
        },
    },
    {
        id: 'wf-release-check',
        kind: 'workflow',
        name: '发布前质量门禁检查',
        nameEn: 'Release Readiness Check',
        description: '发布上线前统一核对版本号、变更日志、类型检查、测试集、敏感信息扫描与回滚方案。',
        descriptionEn: 'Verify version bump, changelog, typechecks, test suite, privacy/secret scan, and rollback readiness before release.',
        category: 'engineering',
        icon: 'rocket-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'release-check',
            slashCommand: 'release-check',
            requiredMcps: ['lmc'],
            requiredSkills: ['verification-discipline'],
            inputs: [
                {
                    key: 'release_scope',
                    label: '本次发布范围与目标环境',
                    labelEn: 'Release Scope & Target',
                    defaultValue: '当前分支待发布变更',
                    placeholder: '例如：Web + Agent 同步发布',
                    required: false,
                },
            ],
            content: `请执行「发布前质量门禁检查」工作流，发布范围：{{release_scope}}。
逐项核验并给出 PASS / FAIL 证据：
1. **代码状态**：检查 \`git status\` 与待发布 diff，确认无遗漏或误提交文件。
2. **版本号与更新日志**：核对版本号同步与双语更新日志（严禁混入私有模块或敏感信息）。
3. **静态检查与测试**：运行 TypeScript 类型检查与全部相关单元测试。
4. **安全与隐私扫描**：确认无硬编码密钥、个人域名/账号或未授权内部路径。
5. **回滚预案**：明确部署前备份点与快速回滚命令。`,
        },
    },
    {
        id: 'wf-prd-review',
        kind: 'workflow',
        name: 'PRD 需求评审与漏洞检查',
        nameEn: 'PRD Review & Gap Audit',
        description: '面向产品与研发：按角色权限、状态机、异常流、数据口径与历史兼容逐项审查 PRD，输出待拍板清单。',
        descriptionEn: 'Audit a PRD for missing roles/permissions, state transitions, edge cases, metrics, and migration impact.',
        category: 'product',
        icon: 'document-text-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'prd-review',
            slashCommand: 'prd-review',
            requiredMcps: [],
            requiredSkills: ['product-prd'],
            inputs: [
                {
                    key: 'prd_source',
                    label: 'PRD 文本、文件路径或钉钉文档链接',
                    labelEn: 'PRD Content or Link',
                    placeholder: '粘贴 PRD 正文或钉钉/云效文档链接',
                    required: true,
                },
            ],
            content: `请执行「PRD 需求评审与漏洞检查」工作流，审查对象：
{{prd_source}}

按以下维度输出结构化评审意见（标注高/中/低优先级）：
1. **目标与非目标**：成功指标是否可量化，范围边界是否清晰。
2. **角色与权限矩阵**：是否遗漏越权、只读、禁用/离职、跨租户隔离场景。
3. **状态机与异常流**：空态、并发冲突、超时重试、部分失败与降级策略是否明确。
4. **数据埋点与历史兼容**：存量数据迁移、老版本客户端兼容与报表口径是否交代清楚。
5. **待拍板决策清单**：列出需要产品/研发/运营在评审会上拍板的问题及推荐默认方案。`,
        },
    },
    {
        id: 'wf-competitor-research',
        kind: 'workflow',
        name: '竞品与行业深度调研',
        nameEn: 'Competitor & Market Research',
        description: '面向产品与运营：实时联网检索竞品功能、定价、体验与口碑，生成横向对比矩阵与 lmc-ui 可视化报告。',
        descriptionEn: 'Research competitors online and deliver a structured feature, pricing, UX, and positioning comparison matrix.',
        category: 'product',
        icon: 'compass-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'competitor-research',
            slashCommand: 'competitor-research',
            requiredMcps: ['lmc'],
            requiredSkills: ['office-deliverables'],
            inputs: [
                {
                    key: 'topic',
                    label: '调研主题与核心竞品',
                    labelEn: 'Topic & Competitors',
                    placeholder: '例如：AI 工作台多账号权限与能力市场对比（竞品 A / B / C）',
                    required: true,
                },
                {
                    key: 'focus_dims',
                    label: '重点对比维度（可选）',
                    labelEn: 'Comparison Dimensions (Optional)',
                    defaultValue: '核心功能、商业定价、交互体验、优劣势与借鉴点',
                    required: false,
                },
            ],
            content: `请执行「竞品与行业深度调研」工作流：
- 调研主题：{{topic}}
- 对比维度：{{focus_dims}}

执行步骤：
1. 主动联网检索最新公开资料、官方定价与更新日志，每条关键事实标注来源与日期（绝不凭记忆编造）。
2. 输出横向对比表（可使用 \`lmc-ui\` 交互面板呈现可筛选矩阵）并总结差异化机会与避坑点。
3. 给出 3 条可落地的产品/运营优先级建议；如用户需要归档分享，导出报告并通过 \`publish_file\` 交付。`,
        },
    },
    {
        id: 'wf-ops-weekly-report',
        kind: 'workflow',
        name: '运营周报与数据异常归因',
        nameEn: 'Ops Weekly Report & Attribution',
        description: '面向运营：汇总钉钉表格/CSV/只读库核心指标，计算同比环比、拆解异常原因并输出图表看板与可下载周报。',
        descriptionEn: 'Aggregate weekly ops metrics from sheets/CSV/SQL, attribute anomalies, and build a dashboard + shareable report.',
        category: 'operations',
        icon: 'stats-chart-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'ops-weekly-report',
            slashCommand: 'ops-weekly-report',
            requiredMcps: ['lmc'],
            requiredSkills: ['ops-analytics', 'office-deliverables'],
            inputs: [
                {
                    key: 'period',
                    label: '统计周期',
                    labelEn: 'Reporting Period',
                    defaultValue: '本周（对比上周）',
                    placeholder: '例如：2026-11-28 ~ 2026-12-04',
                    required: false,
                },
                {
                    key: 'data_source',
                    label: '数据来源（钉钉表链接 / 文件路径 / 核心指标）',
                    labelEn: 'Data Source',
                    placeholder: '粘贴钉钉表格链接、本地 CSV/Excel 路径或指标摘要',
                    required: true,
                },
            ],
            content: `请执行「运营周报与数据异常归因」工作流：
- 统计周期：{{period}}
- 数据来源：{{data_source}}

执行步骤：
1. 读取并校验原始数据（明确时间口径、去重规则与缺失值处理）。
2. 计算核心指标的环比/同比变化，按渠道/人群/模块拆解波动最大的 Top 3 驱动因子。
3. 用 \`lmc-ui\` 生成直观的趋势与漏斗看板，并输出精炼管理层结论（亮点、异常风险、下周动作与负责人）。
4. 如需 Excel / PPT 归档，自动生成规范文件并调用 \`publish_file\` 交付。`,
        },
    },
    {
        id: 'wf-campaign-retro',
        kind: 'workflow',
        name: '活动复盘与多渠道文案改写',
        nameEn: 'Campaign Retro & Copy Adaptation',
        description: '面向运营：梳理活动投放 ROI、转化漏斗与用户反馈，并按公众号/小红书/社群/Push 口径批量输出改写文案。',
        descriptionEn: 'Review campaign ROI/funnel results and generate channel-tailored copy variants for WeChat, social, community, and push.',
        category: 'operations',
        icon: 'megaphone-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'campaign-retro',
            slashCommand: 'campaign-retro',
            requiredMcps: [],
            requiredSkills: ['ops-analytics'],
            inputs: [
                {
                    key: 'campaign_info',
                    label: '活动背景、核心数据或原始文案',
                    labelEn: 'Campaign Summary / Data / Draft',
                    placeholder: '输入活动目标、投入产出数据或待改写的核心卖点',
                    required: true,
                },
                {
                    key: 'channels',
                    label: '目标渠道（可选）',
                    labelEn: 'Target Channels (Optional)',
                    defaultValue: '公众号推文、小红书图文、社群通知、App Push',
                    required: false,
                },
            ],
            content: `请执行「活动复盘与多渠道文案改写」工作流：
- 活动输入：{{campaign_info}}
- 目标渠道：{{channels}}

执行步骤：
1. 若包含投放/转化数据，先输出 ROI 与漏斗复盘（达成率、高转化素材特征、流失环节与下次优化项）。
2. 基于核实卖点按 {{channels}} 分别产出适配各渠道长度与风格的文案版本（严格遵守广告合规，不使用无依据绝对化用语）。
3. 给出 2 组 A/B 标题与首图视觉建议。`,
        },
    },
    {
        id: 'wf-prd-to-testcases',
        kind: 'workflow',
        name: '需求转测试用例（支持写回云效）',
        nameEn: 'PRD to Test Cases (Yunxiao Sync)',
        description: '面向测试：根据 PRD 或云效需求自动生成 P0/P1/P2 测试用例（正常流、边界值、权限越权与异常流），确认后可直写云效测试库。',
        descriptionEn: 'Generate P0/P1/P2 test cases covering happy paths, boundaries, auth/IDOR, and errors, with optional Yunxiao sync.',
        category: 'qa',
        icon: 'checkbox-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'prd-to-testcases',
            slashCommand: 'prd-to-testcases',
            requiredMcps: [],
            requiredSkills: ['qa-testing'],
            inputs: [
                {
                    key: 'requirement',
                    label: '需求编号 / PRD 摘要 / 文档链接',
                    labelEn: 'Requirement / PRD Link',
                    placeholder: '粘贴云效需求 ID、PRD 摘要或钉钉文档链接',
                    required: true,
                },
                {
                    key: 'sync_yunxiao',
                    label: '是否写回云效测试库（可选）',
                    labelEn: 'Sync to Yunxiao (Optional)',
                    defaultValue: '生成后先确认，再写回云效',
                    required: false,
                },
            ],
            content: `请执行「需求转测试用例」工作流：
- 需求输入：{{requirement}}
- 云效同步策略：{{sync_yunxiao}}

执行步骤：
1. 解析需求功能点、角色权限与状态流转，拆出 **P0（主链路冒烟）/ P1（边界与异常）/ P2（兼容与体验）** 用例矩阵（每条包含：用例编号、前置条件、操作步骤、预期结果、数据/权限校验点）。
2. 专门列出**安全与越权反例**（未登录、普通成员越权管理员接口、跨账号/跨租户访问、重复提交与非法入参）。
3. 可同步导出 Excel（\`publish_file\`）；若 \`yunxiao\` MCP 已开启且用户确认，调用 \`create_testcase\` 批量写入云效测试库并关联需求。`,
        },
    },
    {
        id: 'wf-e2e-browser-smoke',
        kind: 'workflow',
        name: '浏览器端到端冒烟与异常取证',
        nameEn: 'E2E Browser Smoke & Diagnostics',
        description: '面向测试与研发：使用隔离浏览器执行核心链路冒烟，通过 browser_inspect_diagnostics 校验 0 Console 报错与 0 异常接口并留存证据。',
        descriptionEn: 'Run real-browser smoke flows with console error and 4xx/5xx network assertions via browser_inspect_diagnostics.',
        category: 'qa',
        icon: 'globe-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'e2e-browser-smoke',
            slashCommand: 'e2e-browser-smoke',
            requiredMcps: ['lmc', 'yulor-browser'],
            requiredSkills: ['qa-testing', 'verification-discipline'],
            inputs: [
                {
                    key: 'target_url',
                    label: '目标环境 URL',
                    labelEn: 'Target URL',
                    placeholder: '例如：https://staging.example.com',
                    required: true,
                },
                {
                    key: 'scenarios',
                    label: '核心冒烟场景清单',
                    labelEn: 'Smoke Scenarios',
                    placeholder: '例如：登录、列表加载、新建提交、编辑保存、权限拦截',
                    required: true,
                },
            ],
            content: `请执行「浏览器端到端冒烟与异常取证」工作流：
- 目标地址：{{target_url}}
- 冒烟场景：{{scenarios}}

执行步骤：
1. 使用隔离浏览器 \`yulor-browser\` 打开 {{target_url}}；若需登录或扫码，立即调用 \`request_browser_handoff\` 请用户接管完成登录（绝不索要密码/Cookie）。
2. 按场景清单逐项执行真实页面交互，并在每个关键节点调用 \`browser_inspect_diagnostics\` 检查：
   - Console Error 与未捕获 JS 异常数为 0；
   - 无预期外的 HTTP 4xx / 5xx 接口错误与网络失败；
   - 标记超过阈值的慢接口。
3. 汇总 PASS / FAIL 实证报告（附失败请求状态码、耗时与关键截图），如存在阻断缺陷通过 \`post_review_item\` 投递至审阅队列并提示是否提报云效缺陷。`,
        },
    },

    {
        id: 'wf-report-polish',
        kind: 'workflow',
        name: '汇报 / 述职一键打磨',
        nameEn: 'Executive Report Polish',
        description: '按需开启：将工作流水账、周报或述职草稿重构为五步高阶汇报稿，附待补数据清单、3 分钟口播提纲与 PPT 分页建议。',
        descriptionEn: 'Restructure raw updates or review drafts into a 5-step executive narrative with missing-data placeholders, a 3-minute spoken outline, and slide skeleton.',
        category: 'product',
        icon: 'sparkles-outline',
        defaultPolicy: 'optional',
        workflow: {
            slug: 'report-polish',
            slashCommand: 'report-polish',
            requiredMcps: [],
            requiredSkills: ['workplace-report-coach'],
            inputs: [
                {
                    key: 'audience',
                    label: '汇报对象',
                    labelEn: 'Audience',
                    defaultValue: '直属上级',
                    placeholder: '例如：直属上级 / 部门负责人 / 跨团队评审 / 晋升评委',
                    required: false,
                },
                {
                    key: 'scene',
                    label: '汇报场景',
                    labelEn: 'Occasion',
                    defaultValue: '项目复盘与进展同步',
                    placeholder: '例如：周报/月报、项目复盘、资源立项、年中/年终述职',
                    required: false,
                },
                {
                    key: 'draft',
                    label: '原始工作要点 / 草稿 / 素材',
                    labelEn: 'Raw Notes / Draft',
                    placeholder: '粘贴你的流水账要点、已有数据或草稿内容',
                    required: true,
                },
            ],
            content: `请执行「汇报 / 述职一键打磨」工作流（遵循 \`workplace-report-coach\` 规范）：
- **汇报对象**：{{audience}}
- **汇报场景**：{{scene}}
- **原始素材**：
{{draft}}

请按以下步骤输出，**严禁编造任何未提供的数字或夸大归因**：
1. **原稿诊断（3 条以内）**：一针见血指出当前素材最容易显得“流水账”或重点散焦的地方，以及汇报对象最关心的决策点。
2. **五步高阶汇报正文**：按「① 一句话结论开场 → ② 问题与业务背景 → ③ 量化结果与体感换算 → ④ 关键案例与取舍动作 → ⑤ 可复用方法论沉淀与下一步」改写；素材中缺失的数据统一标注 \`[待补充：指标/口径]\`，区分已验证事实与预期估算，全文去除空泛黑话。
3. **3 分钟电梯口播版**：提炼可直接脱稿讲述的精简口播脉络（300–450 字）。
4. **PPT 分页骨架与待补数据清单**：给出 4–6 页核心标题与每页建议配图/数据项，最后单独列出需要用户补充核实的 \`[待补充]\` 清单。`,
        },
    },

    // ── Curated Pinned Contexts (Fixed technical & analytical standards injected into sessions) ─
    {
        id: 'ctx-data-verification-pack',
        kind: 'context',
        name: '数据取数核验与复现交付规范',
        nameEn: 'Data Query Verification & Reproducible Pack',
        description: '默认以「索引外置」轻量开启：凡涉及 SQL 取数、数仓/BI 对账或数据分析，回复末尾自动附数据查询与权限缺口说明，并通过 publish_file 交付完整核验报告（.md）与可重复执行核验 SQL（.sql）。',
        descriptionEn: 'Lightweight default-on Skill-Index standard: whenever running SQL, warehouse, or analytics queries, append transparent query & reconciliation notes and deliver a full verification report (.md) plus runnable verification SQL (.sql) via publish_file.',
        category: 'operations',
        icon: 'document-text-outline',
        defaultPolicy: 'default_on',
        context: {
            slug: 'data-verification-pack',
            tags: ['data', 'sql', 'verification', 'analytics', 'audit'],
            injectionMode: 'skill_index',
            triggerHint: '执行 SQL/数仓/DataWorks 取数、数据库对账或基于业务数据出具数字结论时',
            coreRule: '凡真实取数或出数字结论，文末必须附「数据查询说明」并用 publish_file 交付核验报告(.md)与可复跑SQL(.sql)，禁隐瞒权限缺口',
            content: `### 数据取数核验与复现交付规范

当本次任务涉及 **真实数据查询、跨层对账、日志统计、报表核算或基于业务数据得出数字结论**（覆盖 MySQL / PostgreSQL、DataWorks / ODPS / Hive、只读 SQL MCP、日志服务、BI 导出或本地 CSV / Excel 脚本分析）时，必须完整执行以下核验与交付流程：

#### 1. 查询与对账纪律
- **口径前置锁定**：所有结论必须明确统计时间窗、时区、分母/分子定义、去重规则（UV / PV / 订单主键）与金额单位（分/元、含税/未税）。
- **机械留痕优先**：若当前会话挂载了内置只读 SQL 工具 \`sql_get_audit_trail\`，生成核验物料前**必须先调用 \`sql_get_audit_trail\`** 拉取本会话真实执行过的原样 SQL、返回行数、是否被 LIMIT 截断及权限报错记录，严禁凭记忆手抄或美化未实际执行的语句。
- **多层交叉核验与缺口诚实披露**：当存在业务库、同步流水与数仓明细多层数据时，优先做关键总量交叉核验并量化差异比例（例如两层相差 0.09%）；若遇到子账号缺少直连权限、表无权读取、时间窗缺数或查询被截断，**必须在回复与报告中明确写清「未完成独立对账」的边界**，严禁静默跳过或补估数字。

#### 2. 两份必交可复现物料（均通过 \`publish_file\` 交付）
在本地工作区生成以下文件后，**必须调用 \`publish_file\` 交付**（Yulor 网页端与手机端支持直接站内渲染 Markdown 报告与高亮复制 SQL，切勿只贴本机文件路径）：
1. **完整数据核验报告（\`<主题>-data-verification-report.md\`）**：
   - **核心结论与关键数字摘要表**（附统计周期与样本量）
   - **指标口径与分母定义**（字段映射、状态过滤、金额换算、去重键）
   - **数据源与权限核查清单**（逐项列出已查数据源/层级/库表，以及无权限或未连通来源）
   - **交叉核验与差异说明**（多层对账数值、差值比例、截断/空值/异常值检查）
   - **关键明细汇总与分析局限**（待补充实验或后续对账建议）
2. **可重复执行的核验 SQL（\`<主题>-verification.sql\`）**：
   - 文件头以注释写清：目标引擎/方言、数据库名、执行时间、统计时间窗与核心参数。
   - 按步骤编号保留实际执行过的完整只读 SQL（可直接复制到 MySQL / PostgreSQL / DataWorks 等目标引擎复跑）；权限受阻或失败的尝试以注释保留说明，不破坏主脚本可执行性。
   - **安全红线**：严禁在报告或 SQL 中包含数据库密码、连接串 DSN、Token、密钥或个人敏感路径。
   - 若本轮通过 Python / Node 对 CSV / Excel / 日志做了二次加工，同步用 \`publish_file\` 附带可复现脚本（\`.py\` / \`.mjs\`）或按需附带明细表格（\`.csv\` / \`.xlsx\`）。

#### 3. 回复末尾统一呈现格式
在主结论与分析建议之后，用分隔线收尾并保持克制清晰的固定结构：

\`\`\`markdown
---

**数据查询说明**：本次实际查询了 <实际数据源、层级与库表>，统计周期为 <时间窗>；<多层交叉核验差异比例或截断说明>。<若存在无权限/未直连来源，明确写出尚未完成独立对账的边界>。

完整结果和复核语句已保存：
- 查看完整数据核验报告（见上方/下方 \`publish_file\` 交付卡片与链接）
- 查看可重复执行的核验 SQL（见上方/下方 \`publish_file\` 交付卡片与链接）
\`\`\`

#### 4. 适用边界
- 仅讨论 SQL 语法、审阅建表 DDL、规划埋点方案或未实际取数的纯概念问答，无需强行生成核验报告与 \`.sql\` 物料。
- 在只读群聊等无写文件与 \`publish_file\` 权限的受限会话中，文末保留「数据查询说明」与精简关键核验 SQL 片段即可，不强行写盘。`,
        },
    },
    {
        id: 'ctx-mysql-ddl-spec',
        kind: 'context',
        name: 'MySQL / ETL 建表与索引规范',
        nameEn: 'MySQL & ETL DDL Standard',
        description: '开启后每次会话固定注入 MySQL 建表、InnoDB 最小索引纪律、大表存量/增量分离与同步契约前置检查规范。',
        descriptionEn: 'Pin MySQL & ETL DDL standards, InnoDB minimal-index discipline, and backfill vs incremental sync separation into every session.',
        category: 'engineering',
        icon: 'server-outline',
        defaultPolicy: 'optional',
        context: {
            slug: 'mysql-ddl-spec',
            tags: ['mysql', 'ddl', 'etl', 'index'],
            content: `### MySQL / ETL 建表与同步规范
1. **端到端契约前置锁定**：出 DDL 或 ALTER SQL 前，先确认上游权威主键、枚举语义、存量与增量读写路径、同步写入模式（\`update\` / \`replace\`）及时间戳与时区口径。
2. **InnoDB 最小索引纪律**：
   - 二级索引末尾**严禁**冗余追加 \`, id\`（InnoDB 叶子节点已隐式携带聚簇主键 \`id\`）。
   - 千万级批量写入大表避免新增宽低区分度联合索引；存量扫描优先走聚簇主键 \`id\` 分片区间，每个非唯一索引都需论证写放大收益。
3. **存量与增量分离**：大表首次全量灌数与日常增量就绪状态分离，避免单条千万级大事务 \`UPDATE\` 锁表或打爆主从延迟。
4. **先文档后 SQL**：变更先更新需求文档单一事实源，再在群里发出评审 SQL。`,
        },
    },
    {
        id: 'ctx-api-security-spec',
        kind: 'context',
        name: '接口契约与安全隔离红线',
        nameEn: 'API Contract & Security Guardrails',
        description: '开启后固定注入默认拒绝鉴权、多租户隔离、入参严校验、零明文回显与防路径穿越等后端安全开发规范。',
        descriptionEn: 'Pin fail-closed auth, tenant isolation, strict schema validation, zero plaintext secret echoing, and path traversal guardrails into sessions.',
        category: 'engineering',
        icon: 'lock-closed-outline',
        defaultPolicy: 'optional',
        context: {
            slug: 'api-security-spec',
            tags: ['security', 'api', 'auth', 'isolation'],
            content: `### 接口契约与安全隔离红线
1. **默认拒绝（Fail-Closed）与归属校验**：每个接口必须基于服务端权威身份校验角色与资源归属，严禁信任客户端传入的 \`accountId\` / \`role\` / 路径参数。
2. **严格入参校验**：所有外部请求体、查询参数和路径参数必须通过显式白名单 Schema（如 Zod \`.strict()\`）校验长度与格式。
3. **零密钥明文回显与落盘安全**：凭据/Token 写入后仅返回配置状态与脱敏元信息，严禁回显明文、写入日志或暴露到前端存储。
4. **路径与命令安全**：涉及文件路径拼接必须做规范化边界校验防 \`..\` 穿越；禁止拼接未转义用户输入执行 Shell 命令。`,
        },
    },
    {
        id: 'ctx-frontend-ui-spec',
        kind: 'context',
        name: '前端组件与响应式交互规范',
        nameEn: 'Frontend UI & Responsive Spec',
        description: '开启后固定注入设计令牌复用、桌面与移动端断点适配、杜绝文字截断与按钮尺寸抖动的前端体验规范。',
        descriptionEn: 'Pin design-system token reuse, desktop/mobile responsive parity, untruncated readability, and layout-shift prevention rules.',
        category: 'design',
        icon: 'phone-portrait-outline',
        defaultPolicy: 'optional',
        context: {
            slug: 'frontend-ui-spec',
            tags: ['frontend', 'ui', 'responsive', 'a11y'],
            content: `### 前端组件与响应式交互规范
1. **复用既有设计系统**：优先使用项目主题变量、圆角、边框与字体阶梯，保持暗色/亮色模式对比度清晰。
2. **零布局抖动与零误截断**：Tab 切换采用固定等宽容器防止按钮尺寸跳动；卡片与列表优先保证核心标题、关键状态和操作按钮完整可见，不强行挤成单字省略。
3. **桌面端与移动端双断点核验**：改动后确认窄屏与宽屏均无重叠溢出，交互控件补齐 \`accessibilityLabel\` 与键盘/触控点击热区。`,
        },
    },
    {
        id: 'ctx-code-quality-spec',
        kind: 'context',
        name: '代码规范、测试覆盖与提交检查',
        nameEn: 'Code Quality & Verification Spec',
        description: '开启后固定注入最小聚焦改动、类型检查零报错、缺陷必补回归测试以及交付前实证核验规范。',
        descriptionEn: 'Pin minimal scoped diffs, clean typechecks, regression tests for every bug fix, and fresh verification evidence before completion.',
        category: 'engineering',
        icon: 'checkmark-done-outline',
        defaultPolicy: 'optional',
        context: {
            slug: 'code-quality-spec',
            tags: ['quality', 'testing', 'typescript'],
            content: `### 代码规范、测试覆盖与提交检查
1. **最小聚焦改动**：不顺手大范围重构无关代码；改动前先读完整调用链，避免局部修补引入旁路回归。
2. **静态检查与回归测试**：修改后必须运行项目类型检查（如 \`tsc --noEmit\`）及对应单元/集成测试；每个 Bug 修复至少补充一条能复现并锁住根因的回归测试。
3. **交付前实证核验**：以最新一次构建、测试或真实运行输出作为完成依据，如实说明已测范围与未覆盖项。`,
        },
    },
    {
        id: 'ctx-qa-release-spec',
        kind: 'context',
        name: 'QA 测试分级门禁与缺陷单规范',
        nameEn: 'QA Release Gates & Bug Report Spec',
        description: '面向测试与研发：开启后固定注入 L1/L2/L3 分层测试纪律、越权反例核验、真浏览器诊断与缺陷单必填证据规范。',
        descriptionEn: 'Pin L1/L2/L3 test stratification, negative auth checks, real-browser diagnostics, and structured bug evidence standards.',
        category: 'qa',
        icon: 'shield-outline',
        defaultPolicy: 'optional',
        context: {
            slug: 'qa-release-spec',
            tags: ['qa', 'gates', 'bug-report', 'e2e'],
            content: `### QA 测试分级门禁与缺陷单规范
1. **分层回归纪律**：L1 单元/契约校验覆盖纯逻辑与边界；L2 集成/接口冒烟覆盖鉴权、状态码与落库一致性；L3 真浏览器端到端验证覆盖核心交互与 Console/Network 零异常（不能用单测替代真浏览器实测）。
2. **必测反例**：每次涉及权限、多账号或资金/数据写操作的改动，必须覆盖未登录、普通成员越权与跨账号访问负例。
3. **缺陷单必填要素**：环境与版本号、测试账号角色、精确复现步骤、实际结果 vs 预期结果、报错接口路径/状态码及截图或日志证据。`,
        },
    },
    {
        id: 'ctx-ops-brand-copy-spec',
        kind: 'context',
        name: '运营数据口径、文案与合规红线',
        nameEn: 'Ops Metrics & Brand Copy Compliance',
        description: '面向运营与产品：开启后固定注入指标口径透明、归因不臆测、对外文案合规（禁无依据绝对化用语）与多渠道交付规范。',
        descriptionEn: 'Pin transparent metric definitions, evidence-based attribution, advertising copy compliance, and multi-channel formatting rules.',
        category: 'operations',
        icon: 'ribbon-outline',
        defaultPolicy: 'optional',
        context: {
            slug: 'ops-brand-copy-spec',
            tags: ['operations', 'metrics', 'copywriting', 'compliance'],
            content: `### 运营数据口径、文案与合规红线
1. **数据口径先声明**：输出任何同比/环比/转化率前，先标明统计周期、样本量、分母口径与数据来源；缺少数据时明确提示待补充，绝不编造数字。
2. **归因克制有据**：区分「事实变化」与「推测原因」，优先按渠道、人群、素材维度拆分佐证。
3. **对外文案合规红线**：对外推文、活动页、海报与 Push 严禁使用未经证实的绝对化宣传语（如“全网第一/唯一/100% 有效/永久最低”）及未经授权的第三方品牌对比。`,
        },
    },
];

export const BUILTIN_MARKETPLACE_BY_ID: ReadonlyMap<string, BuiltinCatalogItem> = new Map(
    BUILTIN_MARKETPLACE_CATALOG.map((item) => [item.id, item]),
);
