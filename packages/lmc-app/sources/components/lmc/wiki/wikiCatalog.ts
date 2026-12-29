/**
 * The Yulor guide: what each feature is for and how to use it, plus the rules for who sees which
 * article. Pure data and functions, so both can be tested without drawing anything.
 *
 * Hiding an article only keeps the guide relevant. The server decides what an account may do.
 */
import { formatShortcutChord } from '@/keyboard/shortcuts';
import { detectDesktopOs } from '@/utils/lmc/connectAppHelpers';
import type { MarketplaceItemView, MarketplaceKind } from '@/sync/apiMarketplace';

export interface WikiText { zh: string; en: string }
interface WikiSteps { zh: string[]; en: string[] }

export type WikiCategory = 'quickstart' | 'autonomy' | 'devices' | 'team' | 'governance';
export type WikiAudience = 'all' | 'multi_account' | 'co_admin_plus' | 'admin_only';
export type WikiEngine = 'claude' | 'codex' | 'agy';
export type WikiOs = 'macos' | 'windows' | 'linux';
/** Names from the app's icon set, kept as text so the catalog needs no UI code. */
export type WikiIcon =
    | 'rocket-outline' | 'folder-open-outline' | 'sparkles-outline' | 'search-outline' | 'document-text-outline' | 'keypad-outline'
    | 'git-network-outline' | 'paper-plane-outline' | 'time-outline' | 'file-tray-full-outline' | 'stats-chart-outline'
    | 'laptop-outline' | 'globe-outline' | 'ribbon-outline' | 'storefront-outline' | 'library-outline' | 'notifications-outline'
    | 'trophy-outline' | 'chatbox-ellipses-outline' | 'newspaper-outline' | 'share-social-outline'
    | 'people-outline' | 'analytics-outline' | 'checkmark-done-outline' | 'shield-checkmark-outline' | 'git-branch-outline' | 'server-outline';

export type WikiActionKey =
    | 'new_session' | 'marketplace' | 'feedback' | 'changelog' | 'leaderboard' | 'routines' | 'missions' | 'review_queue'
    | 'reflect' | 'tier' | 'connect_pc' | 'usage' | 'members' | 'devices' | 'memory' | 'notifications';

export interface WikiArticle {
    id: string;
    category: WikiCategory;
    audience: WikiAudience;
    /** Governance that a workbench without member accounts has too. */
    forSoleOwner?: boolean;
    requiresEngine?: WikiEngine;
    icon: WikiIcon;
    title: WikiText;
    summary: WikiText;
    /**
     * Text in backticks is shown as something to type or press. A shortcut written `Mod+Shift+F`
     * is shown with the keys of the reader's system.
     */
    steps: WikiSteps;
    tips?: WikiSteps;
    /** Follows `steps` and `tips`, for the system the reader picked. */
    byOs?: Record<WikiOs, { steps: WikiSteps; tips?: WikiSteps }>;
    /** Tips that need a keyboard; left out on phones. */
    desktopTips?: WikiSteps;
    /** `desktop`: folded away on phones. `phone`: shown first there. */
    formFactor?: 'desktop' | 'phone';
    action?: WikiActionKey;
}

export const WIKI_CATEGORIES: ReadonlyArray<{ key: WikiCategory; label: WikiText }> = [
    { key: 'quickstart', label: { zh: '快速上手', en: 'Getting started' } },
    { key: 'autonomy', label: { zh: '协作与自主运行', en: 'Teamwork & autonomy' } },
    { key: 'devices', label: { zh: '设备与扩展', en: 'Devices & extensions' } },
    { key: 'team', label: { zh: '团队互动', en: 'Team' } },
    { key: 'governance', label: { zh: '治理与管理', en: 'Administration' } },
];

export const WIKI_ACTION_LABELS: Record<WikiActionKey, WikiText> = {
    new_session: { zh: '新建会话', en: 'New session' },
    marketplace: { zh: '打开能力市场', en: 'Open Marketplace' },
    feedback: { zh: '打开 Yulor社区与反馈', en: 'Open Yulor Community & Feedback' },
    changelog: { zh: '查看更新日志', en: "See what's new" },
    leaderboard: { zh: '打开天梯榜', en: 'Open leaderboard' },
    routines: { zh: '打开定时任务', en: 'Open routines' },
    missions: { zh: '打开自主任务', en: 'Open missions' },
    review_queue: { zh: '打开审查队列', en: 'Open review queue' },
    reflect: { zh: '打开工作复盘', en: 'Open Reflect' },
    tier: { zh: '绑定电脑并升级', en: 'Bind a PC and upgrade' },
    connect_pc: { zh: '管理已绑定的电脑', en: 'Manage bound PCs' },
    usage: { zh: '打开仪表盘', en: 'Open dashboard' },
    members: { zh: '打开成员管理', en: 'Open members' },
    devices: { zh: '打开设备设置', en: 'Open device settings' },
    memory: { zh: '打开个性化与记忆', en: 'Open memory settings' },
    notifications: { zh: '打开通知设置', en: 'Open notifications' },
};

export const WIKI_ARTICLES: readonly WikiArticle[] = [
    // ── Getting started ──────────────────────────────────────────────────────
    {
        // Edition names and what each unlocks follow utils/lmc/yulorTierCopy.ts; the steps follow LanSshGuideDialog.
        id: 'capability-tier', category: 'quickstart', audience: 'all', formFactor: 'desktop', icon: 'ribbon-outline', action: 'tier',
        title: { zh: '绑定个人电脑，升级能力版本', en: 'Bind your PC and upgrade your edition' },
        summary: { zh: '基础版 · 进阶版 · 专业版：绑定电脑升到进阶版，装上增强组件升到专业版。', en: 'Basic · Plus · Pro: binding a PC gives you Plus, and adding Companion gives you Pro.' },
        steps: {
            zh: ['基础版开箱即用。进阶版让 Agent 在你的电脑上执行命令、读写项目文件；专业版再加上原生极速文件与 Git 操作、本地服务预览、桌面与浏览器协作。', '点下方按钮打开绑定向导，选择电脑的系统。推荐用「桌面助手」：下载 Yulor 设备连接助手，打开后粘贴绑定口令，全程不用命令行。'],
            en: ['Basic works out of the box. Plus lets agents run commands and edit projects on your PC. Pro adds fast native file and Git operations, local previews, and desktop and browser collaboration.', 'Press the button below to open the guide and choose the system of the PC. The Connect App is recommended: download Yulor Connect, open it and paste the pairing code. No command line needed.'],
        },
        byOs: {
            macos: {
                steps: {
                    zh: ['解压并打开助手，按提示在「系统设置 → 通用 → 共享」开启「远程登录」，再点「一键绑定」。', '不用助手时，先开启「远程登录」，再把向导「终端命令」里的命令在「终端」运行一次。', '用户名和局域网 IP 回填后，点「立即测试并保存」。向导默认会同时安装 Yulor Companion 增强组件，装好即为专业版。', '需要桌面操作时，按提示在「系统设置 → 隐私与安全性 → 辅助功能」里授权。'],
                    en: ['Unzip and open the app, turn on Remote Login in System Settings → General → Sharing when it asks, then press its bind button.', 'Without the app, turn on Remote Login yourself and run the guide’s terminal command once in Terminal.', 'Once the username and LAN IP are filled in, press Verify & Save. The guide also installs Yulor Companion by default, which gives you Pro.', 'For desktop control, allow it under System Settings → Privacy & Security → Accessibility when asked.'],
                },
                tips: { zh: ['项目目录写成 `/Users/you/projects`。'], en: ['A project folder looks like `/Users/you/projects`.'] },
            },
            windows: {
                steps: {
                    zh: ['双击打开助手，点「是」允许管理员权限，再点「一键绑定」。', '不用助手时，在开始菜单找到 PowerShell，选「以管理员身份运行」，粘贴向导「终端命令」里的命令。', '两种方式都会装好 OpenSSH 服务并放行防火墙。用户名和局域网 IP 回填后，点「立即测试并保存」。向导默认会同时安装 Yulor Companion 增强组件，装好即为专业版。'],
                    en: ['Double-click the app, choose Yes for administrator rights, then press its bind button.', 'Without the app, find PowerShell in the Start menu, choose Run as administrator and paste the guide’s terminal command.', 'Both set up OpenSSH Server and open the firewall. Once the username and LAN IP are filled in, press Verify & Save. The guide also installs Yulor Companion by default, which gives you Pro.'],
                },
                tips: { zh: ['项目目录写成 `C:\\Users\\you\\projects`。', '提示 sshd 没有装上时，到「设置 → 系统 → 可选功能」添加 OpenSSH 服务器后重试。'], en: ['A project folder looks like `C:\\Users\\you\\projects`.', 'If sshd could not be installed, add OpenSSH Server in Settings → System → Optional features and try again.'] },
            },
            linux: {
                steps: {
                    zh: ['确认已安装并启动 OpenSSH 服务（`sshd`）。', '给助手加上可执行权限后打开，再点「一键绑定」；没有图形界面时，它会在终端里引导。', '不用助手时，把向导「终端命令」里的命令在终端运行一次。', '用户名和局域网 IP 回填后，点「立即测试并保存」。向导默认会同时安装 Yulor Companion 增强组件，它以 `systemd` 用户服务运行，装好即为专业版。', '需要桌面操作时，安装 `xdotool` 和 `wmctrl`。'],
                    en: ['Make sure OpenSSH Server (`sshd`) is installed and running.', 'Make the app executable, open it and press its bind button. Without a desktop, it guides you in the terminal.', 'Without the app, run the guide’s terminal command once in a terminal.', 'Once the username and LAN IP are filled in, press Verify & Save. The guide also installs Yulor Companion by default, as a `systemd` user service, which gives you Pro.', 'For desktop control, install `xdotool` and `wmctrl`.'],
                },
                tips: { zh: ['项目目录写成 `/home/you/projects`。'], en: ['A project folder looks like `/home/you/projects`.'] },
            },
        },
        tips: { zh: ['只绑定你自己的电脑，它要和宿主机在同一局域网。', '绑定口令有时效，过期后在向导里刷新。没有看到助手下载时，说明管理员还没有提供，用终端命令即可。'], en: ['Only bind PCs of your own, on the same local network as the host.', 'Pairing codes expire; get a new one in the guide. If there is no app to download, your administrator has not provided it yet, and the terminal command does the same.'] },
    },
    {
        id: 'new-session', category: 'quickstart', audience: 'all', icon: 'rocket-outline', action: 'new_session',
        title: { zh: '新建会话与选择引擎', en: 'Start a session and pick an engine' },
        summary: { zh: '选好设备、目录和引擎，用一句话说明要做的事，Agent 就会在那台设备上开始工作。', en: 'Choose a device, a folder and an engine, describe the work, and the agent starts on that device.' },
        steps: {
            zh: ['点侧栏顶部的「新建会话」，选择运行设备和工作目录。', '在输入框下方选择引擎：Claude、Codex 或 Antigravity，再选模型和思考强度。', '选择权限模式，决定 Agent 改文件、跑命令前是否要先问你。', '写清目标和做到什么算完成，然后发送。'],
            en: ['Press New session at the top of the sidebar, then choose the device and folder.', 'Below the message box, pick Claude, Codex or Antigravity, then a model and how hard it should think.', 'Pick a permission mode: it decides whether the agent asks before editing files or running commands.', 'Say what you want and when it counts as done, then send.'],
        },
        tips: {
            zh: ['列表里只会出现已安装、并且对你开放的引擎和模型。', '会话开始后仍可在输入框下方切换模型、思考强度和权限。'],
            en: ['You only see engines and models that are installed and open to you.', 'Model, thinking effort and permissions can be changed later, below the message box.'],
        },
        desktopTips: { zh: ['按 `Shift+Tab` 快速切换权限模式。'], en: ['`Shift+Tab` cycles through the permission modes.'] },
    },
    {
        id: 'projects', category: 'quickstart', audience: 'all', icon: 'folder-open-outline',
        title: { zh: '用项目整理会话', en: 'Organize sessions into projects' },
        summary: { zh: '把常用目录固定为项目，该目录及子目录下的会话会自动归到一起。', en: 'Pin a folder as a project, and sessions in it or below it are grouped automatically.' },
        steps: {
            zh: ['在侧栏会话列表顶部切换到「项目」。', '点「添加项目」，选择宿主机目录或个人电脑文件夹，也可以只建一个分类。', '在项目上直接新建会话，会自动使用该目录。', '想手动调整时，打开会话菜单选择「归入项目」。'],
            en: ['Switch to Projects at the top of the session list.', 'Press Add project and choose a folder on the host or on your own computer, or create a plain group.', 'Start sessions from the project to use its folder right away.', 'To move one by hand, open the session menu and choose Move to project.'],
        },
        tips: {
            zh: [
                '移除项目不会删除会话，它们会回到常规列表。',
                '常用会话可以在会话菜单里点「收藏会话」跨设备同步，并在列表筛选里切到「已收藏」随时查看，归档后也不会找不到。',
            ],
            en: [
                'Removing a project keeps its sessions; they return to the regular list.',
                'Choose Star session in any session menu to bookmark it across devices, then pick Starred in the list filter to find it anytime, even after archiving.',
            ],
        },
    },
    {
        id: 'prompt-assistant', category: 'quickstart', audience: 'all', icon: 'sparkles-outline',
        title: { zh: '灵感模板与提示词润色', en: 'Prompt templates and polishing' },
        summary: { zh: '不知道怎么开口就用模板，写得粗略就让 AI 整理成清晰的指令。', en: 'Start from a template, or let AI turn a rough note into a clear instruction.' },
        steps: {
            zh: ['输入框为空时，点输入框里的灯泡按钮浏览「灵感模板」。', '已经写了内容时，同一个按钮会变成星星，点它润色。', '看过结果后点「填入输入框」，不满意可以重写或撤回。'],
            en: ['With an empty message box, press the light bulb to browse templates.', 'Once you have typed something, the same button turns into a sparkle and polishes it.', 'Press Use Prompt to accept the result, or rewrite and undo.'],
        },
    },
    {
        id: 'search-copy', category: 'quickstart', audience: 'all', icon: 'search-outline',
        title: { zh: '搜索消息与一键复制', en: 'Search messages and copy content' },
        summary: { zh: '在会话里查找关键词会直接高亮定位；引用、表格和代码都能一键复制。', en: 'Searching a session highlights and jumps to each match; quotes, tables and code copy in one press.' },
        steps: {
            zh: ['打开会话内搜索并输入关键词，用上一处、下一处逐个跳转。', '电脑上把鼠标移到引用或表格上，手机上点一下，就会出现复制工具条。', '引用可复制为纯文本、富文本、Markdown 或图片。', '选中一段文字，可以引用回复或单独复制。'],
            en: ['Open search in a session, type a word, and step through the matches.', 'Hover over a quote or table, or tap it on a phone, to show the copy bar.', 'Quotes copy as plain text, rich text, Markdown or a picture.', 'Select any text to quote it in a reply or copy it.'],
        },
    },
    {
        id: 'dingtalk-forward', category: 'quickstart', audience: 'all', icon: 'paper-plane-outline',
        title: { zh: '回复气泡一键发到钉钉', en: 'Forward replies to DingTalk' },
        summary: { zh: '在任意助手回复下方点「发到钉钉」，或划词选中段落直接转给同事、自己或已接入机器人的群聊，连同外网可读文件一起送达。', en: 'Press Send to DingTalk under any assistant reply, or select a passage to forward formatted text and external-network-readable files to colleagues, yourself, or bot-connected groups.' },
        steps: {
            zh: ['在启用企业钉钉机器人的中心里，点回复气泡底部的「发到钉钉」按钮，或在划词浮条里点「发到钉钉」。', '点顶部「发给自己」或「最近发送」快速选中对象，也可按姓名、部门或群名搜索并多选同事与群聊。', '按需切换「整条回复」「选中段落」或「仅文件」，可编辑正文、勾选附件并补充一句留言，发送前可切换到钉钉效果预览。', '确认发送后，表格会自动转为手机易读排版，图片与文件会直接上传为钉钉原生图片或文件，离开公司网络也能打开；气泡下方会保留发送回执并支持一键重试失败对象。'],
            en: ['On servers with the company DingTalk robot enabled, press Send to DingTalk below any reply bubble or from the text-selection bar.', 'Pick Send to myself or a recent recipient at the top, or search and multi-select colleagues and bot-connected groups.', 'Switch between Full reply, Selected excerpt, or Files only, edit the text, choose attachments, add an optional note, and preview how it will read in DingTalk.', 'Once sent, Markdown tables are adapted for mobile reading and attached files are delivered as native DingTalk images or files readable outside the office LAN; delivery receipts stay under the bubble with one-click retry for failed recipients.'],
        },
        tips: {
            zh: ['仅展示已接入 Yulor 机器人的群聊；文本、CSV、SQL 等非 Office/PDF 文件会自动打包为 `.zip` 投递以确保外网可直接打开。', '若检测到保密、凭据、财务或手机号等敏感提示，发送前会要求二次确认，且转发不会自动扩大 Yulor 内部查看权限。'],
            en: ['Only groups connected to a Yulor robot appear in the group list; non-Office/PDF text files such as `.md`, `.csv`, or `.sql` are automatically packed as `.zip` so they open outside the office network.', 'When sensitive hints (restricted marks, credentials, financial details, or phone numbers) are detected, an explicit confirmation check is required before sending, and forwarding never widens Yulor internal permissions.'],
        },
    },
    {
        id: 'resource-hub', category: 'quickstart', audience: 'all', icon: 'library-outline',
        title: { zh: '把报告和链接发布到资源中心', en: 'Publish reports and links to the resource hub' },
        summary: { zh: '在回复下方或 HTML 文件卡片上一键发布，之后可在原链接上更新，不必重发地址。', en: 'Publish from under a reply or from an HTML file card, then update in place so the link never changes.' },
        steps: {
            zh: ['在已连接资源中心的服务器上，点回复下方的云朵按钮，或 HTML 文件卡片上的「发布到资源中心」。', '核对名称、简介、项目和类型。若提示已有相似条目，点「改为更新此条目」即可保留原链接、收藏和权限。', '需要持续更新的 HTML 报告可以打开「自动更新」：定稿后更新，草稿与预览不触发。', '发布后，回复下方会留下一行记录：点名称可免登录打开，也可以更新、开关自动更新或发到钉钉。'],
            en: ['On a server connected to a resource hub, press the cloud button under a reply, or Publish to resource hub on an HTML file card.', 'Check the name, description, project and type. If similar entries exist, choose Update this one to keep its link, favorites and permissions.', 'For an HTML report that keeps changing, turn on Update automatically: final versions update it, drafts and previews do not.', 'A line stays under the reply afterwards. Press the name to open the entry signed in, or update it, switch automatic updates, or send it to DingTalk.'],
        },
        tips: {
            zh: ['如果线上版本被别人改过，Yulor 会先停下并显示线上信息，由你决定是否覆盖；自动更新遇到这种情况会暂停，并在消息盒子提醒你。', 'HTML 文件会先在本机解密再上传，须为 UTF-8 编码，大小以资源中心的上限为准。', '看不到按钮时，可能是服务器未连接资源中心、回复里没有 HTML 或外部链接，或这是别人共享给你的会话。'],
            en: ['If someone changed the entry online, Yulor stops and shows what is there so you can decide whether to overwrite it. Automatic updates pause in that case and tell you in the message box.', 'HTML files are decrypted on this device before upload. They must be UTF-8 and within the size the hub allows.', 'No button? The server may not be connected to a resource hub, the reply may have no HTML or outside link, or the chat was shared with you by someone else.'],
        },
    },
    {
        id: 'resource-center', category: 'quickstart', audience: 'all', icon: 'library-outline',
        title: { zh: '在资源中心浏览团队的报告', en: 'Browse the team’s reports in the resource center' },
        summary: { zh: '按日期、封面墙或专题查看团队发布的网页报告和链接，不离开 Yulor 就能全屏阅读、收藏和让 AI 解读。', en: 'See web reports and links the team has published by date, as covers or by topic. Read them full screen, keep favorites and ask AI without leaving Yulor.' },
        steps: {
            zh: ['服务器启用内置资源中心后，点侧栏顶部的书架图标进入；手机上在会话抽屉的顶部。', '用「列表」按日期看，用「封面墙」看页面缩略图；电脑宽屏右侧的展柜会显示结论、来源、权限和已读情况。', '点开后全屏阅读，底部工具栏会在开始滚动时自动收起；点「问 AI 解读」会新建一个私人对话。', '点「发布资源」可拖入 HTML 文件或填写链接，写一句话结论；需要高管过目时打开「呈报高管」。', '「专题」把同一件事的多份报告排成时间线，并标出以哪一份为准。'],
            en: ['Where the server runs its own resource center, press the bookshelf icon at the top of the sidebar. On a phone it is at the top of the session drawer.', 'List goes by date and Covers shows small pictures of the pages. On a wide screen the case on the right adds the conclusion, source, access and who has read it.', 'An entry opens full screen, and the bar at the bottom steps aside once you scroll. Ask AI starts a private chat about it.', 'Press Publish to drop in an HTML file or enter a link, with a one-line conclusion. Turn on Submit to executives when they should see it.', 'Topics put several reports on one subject along a timeline and mark the one to go by.'],
        },
        tips: {
            zh: ['报告在隔离的页面里运行，读不到你的登录信息。', '高管在决策台的「待您过目」里看到呈报内容，可以交代跟进；被交代的人会在消息盒子收到，点开就是那份报告。', '「仅自己」和「指定成员」的内容不会出现在其他人的列表里。下载原文件需要发布者允许。'],
            en: ['Reports run in an isolated page and cannot read your sign-in.', 'Executives find what was submitted under For your review in Executive Desk and can hand over a follow-up. It arrives in the message box and opens that report.', 'Entries for only you or for selected people never appear in anyone else’s list. Downloading the original needs the publisher’s permission.'],
        },
    },
    {
        id: 'files-review', category: 'quickstart', audience: 'all', icon: 'document-text-outline',
        title: { zh: '文件交付、代码阅读与改动审查', en: 'Files, code reading and reviewing changes' },
        summary: { zh: '生成的文件以卡片交付，改动可以逐个文件查看，不用离开会话。', en: 'Finished files arrive as cards and every change can be read without leaving the session.' },
        steps: {
            zh: ['点消息里的文件名，选择预览、下载、分享或保存到 Yulor。', '在会话的文件面板浏览目录，点开就能阅读。', '打开「改动」查看逐文件对比，确认后再继续。', '需要长期保留的成果，让 Agent 直接交付文件，会得到可下载的卡片。'],
            en: ['Press a file name in a message to preview, download, share or save it to Yulor.', 'Browse folders in the file panel and open any file to read it.', 'Open Changes to compare each file before you go on.', 'Ask the agent to deliver a file and you get a card you can download later.'],
        },
        tips: { zh: ['保存到 Yulor 的文件，在原电脑关机后仍可打开。', '助手发布的文件在回复里只出现一次：正文提到它的地方就是文件卡片，图片文件会在卡片顶部显示完整不裁切的预览，点击可放大；句子中间的文件名是一个低调的可点引用。'], en: ['Files saved to Yulor stay available when the original computer is off.', 'A file the assistant publishes appears once in its reply: the card sits where the text mentions it, an image file shows a full, uncropped preview at the top of the card that enlarges on click, and a file name inside a sentence is a quiet clickable reference.'] },
        desktopTips: { zh: ['按 `Mod+P` 按名称打开文件，按 `Mod+Shift+F` 搜索整个仓库。'], en: ['`Mod+P` opens a file by name, and `Mod+Shift+F` searches the repository.'] },
    },
    {
        id: 'shortcuts', category: 'quickstart', audience: 'all', formFactor: 'desktop', icon: 'keypad-outline',
        title: { zh: '斜杠命令与键盘快捷键', en: 'Slash commands and shortcuts' },
        summary: { zh: '在输入框里键入 `/` 或 `@`，常用操作不用找菜单。', en: 'Type `/` or `@` in the message box to reach common actions without menus.' },
        steps: {
            zh: ['键入 `/` 列出命令、技能和已启用的工作流，例如 `/compact` 压缩上下文、`/goal` 设定会话目标。', '键入 `@` 按名称引用项目里的文件。', '在会话里按 `Mod+F` 搜索消息、`Mod+P` 打开文件、`Mod+Shift+F` 搜索整个仓库。', '在代码阅读器里按 `Mod+F` 查找、`Mod+G` 跳转到行。', '在「设置 → 通用与对话」启用命令面板后，浏览器里按 `Mod+Alt+K`，桌面应用里按 `Mod+K`。'],
            en: ['Type `/` for commands, skills and enabled workflows, such as `/compact` to shorten the context or `/goal` to set a goal.', 'Type `@` to mention a project file by name.', 'In a session, `Mod+F` searches messages, `Mod+P` opens a file and `Mod+Shift+F` searches the repository.', 'In the code reader, `Mod+F` finds and `Mod+G` goes to a line.', 'Turn on the command palette in Settings → General & Chat, then press `Mod+Alt+K` in a browser or `Mod+K` in the desktop app.'],
        },
    },
    // ── Teamwork & autonomy ──────────────────────────────────────────────────
    {
        id: 'hub-workers', category: 'autonomy', audience: 'all', icon: 'git-network-outline',
        title: { zh: '中枢与执行节点', en: 'Hubs and workers' },
        summary: { zh: '让一个会话负责拆解和验收，把任务分给其他会话并行完成，还能换一个模型来复审。', en: 'One session plans and accepts the work while others do it in parallel, even with a different model reviewing.' },
        steps: {
            zh: ['在会话菜单里选择「协作…」，把当前会话设为总控，它就是中枢。', '直接对中枢说「起一个执行单元」，或在协作页绑定已有会话。', '中枢会派发任务、等待回报并逐项验收，你在中枢里看进度即可。', '重要改动可以要求换一个模型独立复审。'],
            en: ['Open the session menu, choose Collaboration… and make this session the controller. It is now a hub.', 'Ask the hub to start a worker, or link an existing session on the same page.', 'The hub hands out tasks, waits for reports and checks each one. You follow progress there.', 'For important changes, ask for a review by a different model.'],
        },
        tips: {
            zh: ['小改动直接在一个会话里做更快，任务能真正并行时再用中枢。', '中枢会话顶部栏的「执行节点编排胶囊」实时汇总运行中、休眠中与已挂载定时巡检的节点，点开即可一键跳转、分屏或停止，不遮挡对话正文；左侧栏收起后是 64px 竖栏，中间的会话缩略图悬停即可速览并切换会话。', '你的会话默认能感知彼此在做什么，并提示同一文件夹的冲突；可在「设置 → 通用与对话」关闭，单个会话也能在会话菜单里设为私密隔离。'],
            en: ['Small changes are quicker in one session. Use a hub when work can really run in parallel.', 'The Hub Orchestration Capsule in the top session header shows live, sleeping, and routine-bound workers so you can jump, split-view, or stop without covering chat text; collapse the sidebar to a 64px rail and hover over its session thumbnails to look through and switch sessions.', 'Your sessions are aware of each other and flag work in the same folder. Turn this off in Settings → General & Chat, or keep one session private from its menu.'],
        },
    },
    {
        id: 'autopilot', category: 'autonomy', audience: 'all', formFactor: 'phone', icon: 'paper-plane-outline', action: 'missions',
        title: { zh: '自主推进（Autopilot）', en: 'Autopilot' },
        summary: { zh: '写下目标即可一键开始，Agent 会在当前会话里持续推进，遇到高风险操作会停下来等你批准。', en: 'Enter a goal and start in one tap. The agent keeps working in this session and stops for your approval before risky actions.' },
        steps: {
            zh: ['点输入框里的火箭按钮，或输入 `/autopilot`；写成 `/autopilot 目标` 会直接开始。', '输入你想持续推进的目标，直接点「开始自主推进」，无需手动配轮次或 Token。', '运行时在输入框上方查看状态，随时暂停、恢复或停止。', '遇到推送代码等高风险操作会弹出审批卡，看清命令后再批准或拒绝。'],
            en: ['Press the rocket in the message box or type `/autopilot`. With a goal, as in `/autopilot fix the tests`, it starts at once.', 'Enter your goal and press Start Autopilot—no turns, tokens, or budget knobs required.', 'Follow status above the message box, and pause, resume or stop whenever you like.', 'Risky actions such as pushing code show an approval card. Read the command, then approve or reject.'],
        },
        tips: {
            zh: ['Agent 也可以在对话中提议自主推进，只有你点开始才会运行。', '启动、暂停和审批需要在网页端操作。', '在「自主任务」面板点「新建自主任务」，默认挂载到一个已有的中枢会话：选好会话后，引擎、设备和目录都沿用它；已经有任务的会话不能再选。', '想在独立工作区里运行，在同一个表单里切到「独立 Worktree」。'],
            en: ['The agent may propose Autopilot itself. Nothing runs until you press start.', 'Starting, pausing and approving happen in the web app.', 'In the Missions panel, New Mission mounts on an existing hub session by default: pick the session and the mission takes its engine, machine and folder. A session that already has a mission cannot be picked.', 'To work in a separate worktree, switch to Isolated worktree in the same form.'],
        },
    },
    {
        id: 'browser-preview', category: 'autonomy', audience: 'all', icon: 'globe-outline',
        title: { zh: '实时预览与接管浏览器', en: 'Watch and take over the browser' },
        summary: { zh: 'Agent 使用浏览器时，对话里会出现一张预览卡，随时能看到它打开了什么。', en: 'When the agent uses a browser, a preview card in the chat shows what it has open.' },
        steps: {
            zh: ['让 Agent 打开网页或检查页面，对话里会出现浏览器预览卡，画面随操作更新。', '点画面放大查看；点「此前进展」查看每一步，再点某一步看详情。', '点「打开远程浏览器」可以自己操作；需要登录或扫码时，按钮会变成「接管浏览器」。'],
            en: ['Ask the agent to open or check a page. A preview card appears in the chat and follows along.', 'Press the picture to enlarge it. Prior steps lists what was done, and each step opens its details.', 'Open browser lets you use it yourself. When a sign-in is needed, the button becomes Take over.'],
        },
        tips: {
            zh: [
                '实时画面只在使用 Yulor 浏览器时提供；使用你自己的 Chrome 时只显示步骤和截图。',
                'Yulor 浏览器会自动保存并按账号加密同步跨节点登录态（含临时会话 Cookie），换节点或闲置 60 分钟重启后通常无需重新登录。',
            ],
            en: [
                'The live picture is for Yulor Browser. With your own Chrome, the card shows steps and screenshots only.',
                'Yulor Browser saves and encrypts your sign-in cookies per account across cluster nodes, so switching nodes or waking after a 60-minute idle sleep keeps you signed in.',
            ],
        },
    },
    {
        id: 'routines', category: 'autonomy', audience: 'all', icon: 'time-outline', action: 'routines',
        title: { zh: '定时任务与巡检', en: 'Routines' },
        summary: { zh: '让固定的指令按时发到指定会话，例如每天早上汇总进展。', en: 'Send a fixed instruction to a session on schedule, such as a summary every morning.' },
        steps: {
            zh: ['点侧栏的「自动化中心」，切到「定时巡检」，再点「新建任务」。', '选择目标会话，写好要执行的指令。', '选择周期：每 N 分钟、每天、工作日或 Cron 表达式，并确认时区。', '保存后可以先点「立即执行」试一次。'],
            en: ['Open Automation in the sidebar, switch to Routines, then press New routine.', 'Choose the session and write the instruction to run.', 'Choose every N minutes, daily, weekdays or a cron expression, and check the time zone.', 'After saving, press Run now to try it once.'],
        },
        tips: { zh: ['任务保存在服务端，页面关闭后仍会触发，但运行会话的设备需要在线。', '默认开启「独立执行节点」模式：定时巡检在隔离节点里自动唤醒执行，完成后把一行结论回传中枢会话并自动休眠释放资源，不打断你的日常对话。', '新建时可以给任务贴「电子员工标签」：选一个常用岗位，再起个名字、挑个图标。「自动化中心」的「运行总览」会把定时巡检、自主任务和数字专员汇总在一起，还可以搜索和筛选；桌面版把鼠标移到侧栏的自动化按钮上，就能看到谁在岗、谁需要你处理。'], en: ['Routines live on the server and run with the page closed, but the session’s device must be online.', 'By default, routines run in Isolated worker mode: an isolated worker wakes on schedule, reports a concise one-line summary back to the Hub session, and auto-sleeps without interrupting your chat.', 'Give a routine or mission an AI crew identity: pick a role, then add a name and an icon. Overview in Automation lists scheduled checks, missions and team specialists together, with search and filters. On a computer, point at the automation button in the sidebar to see who is on duty and who needs you.'] },
    },
    {
        id: 'digital-specialists', category: 'autonomy', audience: 'all', icon: 'sparkles-outline',
        title: { zh: '数字专员', en: 'Digital specialists' },
        summary: { zh: '固定岗位、固定负责人的 AI 同事：可以派单、定时巡检，也能响应外部事件，每次执行都有台账。', en: 'AI colleagues with a fixed duty and a named owner. Give them work, let them run on a schedule or react to events, and find every run in one ledger.' },
        steps: {
            zh: ['打开「自动化中心」，切到「数字专员」。「专员花名册」列出每位专员的职责、负责人、执行设备和近 7 天的运行情况。', '点「派单」，写清任务标题和要求。提交后会跳到「执行台账」，进展、结论和成果链接都在这里。', '专员有三种触发方式：「人工派单」由成员发起，「定时巡检」到点自动执行，「事件触发」由外部系统通过带签名的 Webhook 发起。', '遇到高风险操作，专员会停下来请示。负责人或审批人在台账或消息盒子里查看原因和拟执行方案，再选「批准继续」或「拒绝中止」。', '管理员点「新建专员」设定身份、负责人、可见范围、执行设备和触发方式，并可随时停用。'],
            en: ['Open Automation and switch to Specialists. On duty lists each one with its duty, owner, computer and the last seven days.', 'Press Give work and describe the task. You land in the Run ledger, where progress, conclusions and result links appear.', 'Three things can start a specialist: By hand, when a member gives it work; On a schedule, at set times; and On an event, when another system sends a signed webhook.', 'Before a risky step the specialist stops and asks. The owner or an approver reads the reason and the plan in the ledger or Message Box, then chooses Approve and continue or Reject and stop.', 'Administrators press New specialist to set its identity, owner, audience, computer and triggers, and can pause it at any time.'],
        },
        tips: {
            zh: ['权限只有「只读」和「默认」两档，不提供免审批模式。为专员选定「允许使用的能力」后，它只能使用这些能力。', 'Webhook 密钥只在创建或更换时显示一次。遗失后请更换，旧密钥会立即失效。', '开启「展示在 Yulor 决策台」后，读者可以看到专员的状态和最新成果。'],
            en: ['Permission is either Read-only or Standard. There is no mode that skips approval. Once you choose Allowed capabilities, the specialist can use only those.', 'A webhook secret is shown once, when it is created or replaced. If it is lost, replace it; the old one stops working at once.', 'With Show in Yulor Executive Desk on, readers see its status and latest result.'],
        },
    },
    {
        id: 'reading-room', category: 'autonomy', audience: 'all', icon: 'newspaper-outline',
        title: { zh: 'Yulor 决策台', en: 'Yulor Executive Desk' },
        summary: { zh: '面向管理员与受邀高管的杂志式周报阅览空间，一眼掌握团队进展、数字员工战报并随时发问。', en: 'An editorial briefing lounge for administrators and granted executives to browse visual weekly editions, digital staff showcases, and ask follow-up questions directly.' },
        steps: {
            zh: ['管理员或已授权高管可在左侧 64px 导航栏点「Yulor 决策台」进入，高管账号打开首页时也会默认直达。', '顶部问答栏可直接向 AI 发问并顺滑进入会话；下方按刊期浏览封面、按月份或关键词检索过刊，点开进入全屏缩放阅读。', '想回到日常工作台时，点右上角「退出决策台」即可返回上一个工作页面或最近活跃会话。'],
            en: ['Administrators and granted executives can open Yulor Executive Desk from the 64px left rail; executive accounts also land there by default.', 'Ask a question from the top bar to start a chat right away, browse or filter editions by month and keyword below, and open any issue in the fullscreen zoom reader.', 'Press Exit Executive Desk in the top right anytime to return to your previous page or latest active chat.'],
        },
        tips: {
            zh: ['管理员可在决策台顶部的「发布与管理」上传封面与多页长图、管理草稿与查看已读名单，并在成员治理里为指定高管开启决策台权限。', '服务端接入团队共享知识空间后，决策台会多出「知识结晶」栏目：可按类型筛选、搜索、打开全文，并就某一条直接提问。内容只读，未接入时不显示。', '服务端启用内置资源中心后，问答栏下方会出现「核心看板」和「待您过目」：看板点一下就全屏打开，呈报的报告可以沉浸阅读、问 AI 解读、交代跟进或钉到首屏。'],
            en: ['Admins can upload covers and multi-page spreads, manage drafts, and check reader lists under Publish & manage, and grant Executive Desk access to executives in member governance.', 'When the server is connected to a shared team knowledge space, a Knowledge section appears: filter by type, search, open the full text and ask about an entry. It is read-only, and hidden when nothing is connected.', 'Where the server runs its own resource center, Dashboards and For your review appear below the question bar: one press opens a dashboard full screen, and submitted reports can be read, explained by AI, followed up or kept at hand.'],
        },
    },
    {
        id: 'executive-intelligence', category: 'autonomy', audience: 'multi_account', icon: 'search-outline',
        title: { zh: '跨团队检索', en: 'Search across teams' },
        summary: { zh: '在 Yulor 决策台里一次搜遍团队知识、期刊与定时报告、社区与反馈、共享会话和同事开放的工作，面向管理员与已授权高管。', en: 'Search team knowledge, issues and scheduled reports, community and feedback, shared chats, and open work in one go inside Yulor Executive Desk. For administrators and granted executives.' },
        steps: {
            zh: ['打开「Yulor 决策台」，在问答栏下方找到「跨团队检索」。', '输入项目、同事或主题，停顿片刻结果就会按来源分组列出；也可以只点一个来源，直接看它的最新内容。', '期刊、社区帖子和共享会话可以点开查看原文。', '点「让 AI 解读这些结果」，会带着当前结果开一个新会话，继续追问即可。'],
            en: ['Open Yulor Executive Desk and find Search across teams under the question bar.', 'Type a project, person or topic. After a short pause the results appear, grouped by source. Pick a single source to see its latest entries without typing.', 'Open an issue, a community post or a shared chat to read the original.', 'Press Ask AI about these to start a new chat with the current results, then keep asking there.'],
        },
        tips: {
            zh: ['同事的工作只显示本人愿意公开的摘要，看不到对话内容；关闭「开放工作摘要」的同事不会出现。', '共享会话只列出已经共享给你的那些，检索不会扩大任何人的查看权限。'],
            en: ['Work in progress shows only the summary a colleague chose to share, never the chat. Anyone who turned sharing off does not appear.', 'Only chats already shared with you are listed. Searching does not widen anyone’s access.'],
        },
    },
    {
        id: 'review-queue', category: 'autonomy', audience: 'all', formFactor: 'phone', icon: 'file-tray-full-outline', action: 'review_queue',
        title: { zh: '随时审查与审批', en: 'Review and approve anywhere' },
        summary: { zh: '审查队列把各个会话里等你决定的事集中到一处，手机上也能处理。', en: 'The review queue gathers everything that waits for your decision, on your phone too.' },
        steps: {
            zh: ['点侧栏的「自动化中心」（手机在会话抽屉顶部），切到「待审队列」，数字表示还有几项待处理。', '看过方案、改动、告警等条目的摘要后，批准或忽略。', '需要上下文时点「打开会话」跳回原处。'],
            en: ['Open Automation in the sidebar, or at the top of the session drawer on a phone, and switch to Reviews. The number shows how many items are open.', 'Read the summary of each plan, change or alert, then approve or dismiss it.', 'Press Open session when you need the context.'],
        },
    },
    {
        id: 'reflect', category: 'autonomy', audience: 'all', icon: 'stats-chart-outline', action: 'reflect',
        title: { zh: '工作复盘（Reflect）', en: 'Reflect on your work' },
        summary: { zh: '按时间范围回看做过的会话，快速整理成周报或复盘。', en: 'Look back over your sessions and turn them into a weekly update.' },
        steps: {
            zh: ['点左下角头像打开账户菜单，选择「工作复盘」。', '选择近 7 天、近 30 天或全部。', '用「AI 润色」整理成文，或复制为 Markdown。'],
            en: ['Press your avatar at the bottom left and choose Work Recap.', 'Choose the last 7 days, 30 days or everything loaded.', 'Let AI refine it, or copy it as Markdown.'],
        },
    },
    // ── Devices & extensions ─────────────────────────────────────────────────
    {
        id: 'personal-computer', category: 'devices', audience: 'all', formFactor: 'desktop', icon: 'laptop-outline', action: 'connect_pc',
        title: { zh: '管理已绑定的电脑', en: 'Manage your bound PCs' },
        summary: { zh: '绑定之后，在这里检查连接、更新增强组件，并决定 Agent 在你的电脑上能做什么。', en: 'Once a PC is bound, check its connection, update Companion and decide what agents may do on it.' },
        steps: {
            zh: ['打开已绑电脑列表，点检测查看 SSH 和增强组件是否正常。', '在安全策略里选择严格防护、只读审阅或自由模式，也可以逐项开关命令、写文件、桌面和剪贴板。', '在操作审计里查看最近执行和被拦截的动作。', '增强组件有新版本时，在同一处升级。'],
            en: ['Open the list of bound PCs and run a check to see whether SSH and Companion work.', 'Choose Strict guard, Read-only or Unrestricted, or switch commands, file writes, desktop and clipboard one by one.', 'Read the audit log for recent and blocked actions.', 'Update Companion in the same place when a new version is out.'],
        },
        tips: {
            zh: [
                '可以绑定多台电脑，用名字区分。',
                '桌面操控默认优先走后台无打扰链路（独立浏览器 CDP → 原生 UI 控件 → 后台窗口消息与 OCR 定位），仅在显式允许时才走硬件键鼠并自动恢复鼠标与焦点；可在安全策略里开关后台操作时的透明蓝色提示框。',
                '想先停一下，在那台电脑上新建 `~/.yulor-companion/paused` 文件，删除后恢复。',
            ],
            en: [
                'You can bind several PCs and tell them apart by name.',
                'Desktop control runs background-first (isolated CDP browser, native UI trees, then targeted window messages with native OCR) so it avoids moving your mouse or stealing focus; toggle the click-through blue indicator frame in the security policy.',
                'To pause, create the file `~/.yulor-companion/paused` on that PC. Delete it to resume.',
            ],
        },
    },
    {
        id: 'marketplace', category: 'devices', audience: 'all', icon: 'storefront-outline', action: 'marketplace',
        title: { zh: '能力市场', en: 'Marketplace' },
        summary: { zh: '为会话接入工具（MCP）、技能、工作流和固定上下文，也能看看团队在用什么、怎么评价。', en: 'Give sessions tools (MCP), skills, workflows and pinned contexts, and see what your team uses and says about them.' },
        steps: {
            zh: ['点左下角头像里的「能力市场」打开独立商店窗口，「设置 → 能力市场」里是同一个页面。首页「精选广场」依次是团队推荐与官方能力、近期热议，以及可按使用、点赞、讨论或时间排序的团队共创。五个标签页版式一致，标签下方的概览条右侧可打开「我已启用」。', 'MCP 连接外部工具和数据，Skill 教 Agent 一类做法，Workflow 是可重复的步骤，固定上下文会附在每个会话里。', '找到需要的能力，点「开启」；标着「待配置」的，先补上地址或凭据。', '点卡片进入整页详情：直接预览技能、工作流或上下文的正文，MCP 则显示连接方式并可检测连接；点「返回能力市场」或按 Esc 回到原来的位置。', '点卡片上的评论数，直接进入详情页下方的讨论：可以给评论加上心得、建议、反馈或提问标签，回复他人、标记「有用」，再按分类或最有用筛选排序。', '工作流开启后，在输入框键入 `/` 就能运行。', '也可以直接在会话里说要做什么，Agent 会查找合适的能力，征得你同意后开启。'],
            en: ['Press Marketplace in the account menu to open the store in its own window; Settings → Marketplace shows the same pages. Discover starts with recommended and official capabilities, then recent discussions, then everything the team made, sorted by use, likes, discussion or date. All five tabs share one layout, and the bar under them opens everything you have enabled.', 'MCP connects tools and data, a skill teaches a way of working, a workflow repeats a set of steps, and a pinned context goes with every session.', 'Press Enable to turn one on. If it says Set up, fill in the address or credentials first.', 'Press a card to open its full page: read a skill, workflow or context in place, or see how an MCP connects and test it. Back to Marketplace, or Esc, returns you to where you were.', 'Press the comment count on a card to go straight to the discussion on its page. Tag a comment as a tip, idea, issue or question, reply to others, mark what helped, and filter or sort the thread.', 'Run an enabled workflow by typing `/` in the message box.', 'Or just say what you need: the agent looks for a fitting capability and asks before turning it on.'],
        },
        tips: { zh: ['只有团队看得到的能力才有讨论；个人能力先共享给团队，审核通过后即可评论。', '自己创建或共享的能力可以在详情里编辑并发布新版本，也能查看版本历史、恢复旧版本。', '自建 MCP 时，把地址、令牌设为「订阅者配置项」，共享后每人填自己的；服务地址可指向本人已验证绑定的电脑。', '远程 MCP 提示需要 OAuth 授权时，点「去授权」在弹出窗口登录一次即可；若服务方仅允许本机回环回调，复制跳转到 127.0.0.1 后的完整地址栏链接粘贴回来即可完成，后续由服务端加密保存并自动续签。', '凭据请填在能力市场里，不要发在聊天中。', '固定上下文会占用每次对话的篇幅，只开真正需要的。', '4,000 字以内的硬性红线用「常驻直注」；长流程和指南用「索引外置」，每轮只带一行索引，用到时再读全文。'], en: ['Only capabilities the team can see have a discussion. Share a personal one first; comments open once it is approved.', 'Capabilities you made or shared can be edited and published as new versions from their details, with a history you can restore from.', 'When you build an MCP, make its address and token Subscriber Fields so each person fills their own after you share it. The address may point at their own verified bound computer.', 'When a remote MCP asks for OAuth sign-in, press Authorize and sign in once in the window that opens; if a provider only allows loopback redirects, paste the full 127.0.0.1 URL from the address bar back into Yulor. The server keeps the token encrypted and renews it.', 'Enter credentials in the Marketplace, never in a chat.', 'Pinned contexts use room in every conversation, so keep only the ones you need.', 'Keep hard rules under 4,000 characters Always on. Put long procedures and guides in the Skill index: one line per turn, the full text read when needed.'] },
    },
    {
        id: 'memory', category: 'devices', audience: 'all', icon: 'library-outline', action: 'memory',
        title: { zh: '知识记忆', en: 'Memory' },
        summary: { zh: '让 Agent 记住你的偏好、决定和经验，换会话、换引擎也能接上。', en: 'The agent remembers preferences, decisions and lessons across sessions and engines.' },
        steps: {
            zh: ['在「设置 → 个性化」里确认记忆已开启。', '重要的决定直接说「记住这件事」，以后可以问「之前是怎么定的」。', '在同一处设置回答的风格和自定义指令。'],
            en: ['Check that memory is on in Settings → Personalization.', 'Say “remember this” for decisions that matter, and later ask what was decided.', 'Set the tone and your own instructions in the same place.'],
        },
        tips: { zh: ['不要让 Agent 记住密码、令牌等敏感信息。'], en: ['Never ask the agent to remember passwords or tokens.'] },
    },
    {
        id: 'push', category: 'devices', audience: 'all', formFactor: 'phone', icon: 'notifications-outline', action: 'notifications',
        title: { zh: '多端访问与推送通知', en: 'Multi-device access & notifications' },
        summary: { zh: '集中管理 PC 网页端、手机 Web 推送与钉钉机器人配置，离开电脑也能顺手续办并收到通知。', en: 'Configure PC Web, mobile Web Push, and DingTalk Bot from one place so you can continue work and receive alerts anywhere.' },
        steps: {
            zh: ['iPhone：用 Safari 打开 Yulor，点分享，选「添加到主屏幕」，再从主屏幕图标打开。', '安卓：用 Chrome 打开 Yulor，在菜单里选「添加到主屏幕」或「安装应用」。', '电脑：macOS、Windows 和 Linux 上，用 Chrome、Edge 等浏览器打开即可。', '进入「设置 → 通知与提醒」开启本机浏览器提醒和手机推送；访问地址、二维码与钉钉机器人仍在「设置 → 多端访问」。'],
            en: ['iPhone: open Yulor in Safari, press Share, choose Add to Home Screen, then open it from there.', 'Android: open Yulor in Chrome and choose Add to Home screen or Install app from the menu.', 'Computer: on macOS, Windows and Linux, open it in a browser such as Chrome or Edge.', 'Go to Settings → Notifications to turn on browser alerts and phone Web Push. The address, QR code and DingTalk Bot stay under Settings → Multi-Device Access.'],
        },
        tips: { zh: ['iPhone 需要 iOS 16.4 或更高版本，并且必须从主屏幕图标打开。', '推送需要受信任的 HTTPS 地址；多端访问页内置二维码，扫码即可在手机打开。', '之前拒绝过权限的，要到系统设置里重新允许。'], en: ['iPhones need iOS 16.4 or later, and Yulor must be opened from the Home Screen.', 'Notifications need a trusted HTTPS address; scan the QR code in Multi-Device Access to open Yulor on your phone.', 'If you once refused permission, allow it again in the system settings.'] },
    },
    {
        id: 'notification-hub', category: 'devices', audience: 'all', icon: 'notifications-outline', action: 'notifications',
        title: { zh: '通知与提醒、钉钉主动消息', en: 'Notifications and DingTalk proactive messages' },
        summary: { zh: '所有提醒集中在一页：本机浏览器提醒、手机推送、钉钉单独发给你的消息，以及管理员提醒。', en: 'Every alert on one page: browser alerts, phone push, DingTalk messages sent to you, and alerts for managers.' },
        steps: {
            zh: ['打开「设置 → 通知与提醒」。', '本机提醒和手机推送分别开启，只对当前设备生效。', '钉钉主动提醒：确认已启用机器人并绑定钉钉，打开总开关，再选需要的事项。', '点「发送测试消息」确认钉钉能收到。'],
            en: ['Open Settings → Notifications.', 'Turn on browser alerts and phone push; each applies to this device only.', 'DingTalk messages: check the bot is enabled and your DingTalk is linked, turn on the main switch, then pick the events.', 'Press Send a test message to confirm DingTalk receives it.'],
        },
        tips: {
            zh: ['「会话完成」默认关闭，需要时再打开；「仅在离开时提醒」可避免正在使用时重复打扰。', '管理员还能看到管理提醒；全局开关只有管理员可改。', '旧版服务端没有钉钉主动提醒，页面会直接说明。'],
            en: ['Session finished is off by default; Only when you are away avoids repeats while you are working.', 'Managers also see their own alerts; only an administrator can change the global switches.', 'Older servers have no DingTalk proactive messages, and the page says so.'],
        },
    },
    // ── Team ─────────────────────────────────────────────────────────────────
    {
        id: 'leaderboard', category: 'team', audience: 'multi_account', icon: 'trophy-outline', action: 'leaderboard',
        title: { zh: '天梯榜与战力名片', en: 'Leaderboard and profile card' },
        summary: { zh: '看看团队里谁在用、怎么用，也能把自己的成绩做成图片分享。', en: 'See how the team uses Yulor, and share your own results as a picture.' },
        steps: {
            zh: ['从账号菜单打开天梯榜，切换本周、近 30 天或累计。', '按深度效能、知识沉淀、能力生态查看分榜，点成员看六项指标。', '打开自己的名片，保存或复制图片。'],
            en: ['Open the leaderboard from the account menu and choose this week, 30 days or all time.', 'Compare usage, knowledge and ecosystem boards, and open a member to see six measures.', 'Open your own card to save or copy it as a picture.'],
        },
        tips: { zh: ['分数怎么算，可以在榜单的「积分规则」里查看。', '榜单右上角的「积分商店」显示可用积分，点开就在同一个窗口里兑换和装扮，返回即可看到效果。'], en: ['The leaderboard shows exactly how points are calculated.', 'The Shop button at the top right shows your available points; redeem and dress up in the same window, then go back to see the result.'] },
    },
    {
        id: 'community-honors', category: 'team', audience: 'multi_account', icon: 'ribbon-outline',
        title: { zh: '社区功能：勋章、头像框与积分商店', en: 'Community: badges, frames and the points shop' },
        summary: { zh: '永久成就与纪念勋章、统一头像框衣柜、迷你名片和积分商店，在天梯榜里和「设置 → 社区功能」都能进入。', en: 'Permanent achievements, commemorative medals, one frame wardrobe, mini profile cards and a points shop, reachable from the leaderboard and from Settings → Community.' },
        steps: {
            zh: ['打开「设置 → 社区功能」，或在天梯榜里点右上角的「积分商店」。「头像框衣柜」里可以选跟随节日、不使用、荣誉与纪念框、已兑换的商店框，或任意一款全员免费的节日框。', '在「勋章与展示」挑 1 枚显示在名字旁的勋章、最多 3 枚名片展示勋章、1 个称号和 1 张名片背景。永久成就解锁后一直保留；内测、公测等特别与纪念勋章由管理员授予。', '在能力市场（包括评论区）、产品反馈和天梯榜点成员的名字或头像行可以打开迷你名片，查看展示勋章与全队解锁比例，并直接点赞鼓励。', '在「积分商店」用可用积分兑换头像框、称号、名片背景和消息气泡。', '消息气泡有两条路：在「设置 → 个性化」里免费选 10 种基础样式（6 种纯色，加上跟随强调色、磨砂玻璃、终端和暖纸）；或者在社区里装备一款气泡，它会替换基础样式，共享会话里的同事也能看到你的气泡。', '商店顶部的「个人定制」可以各花 1000 积分定制一个自己写的称号（2–16 个字）和一张自己上传的名片背景。两者各只有一个槽位，再次定制会替换原来的且不退积分；装备和卸下不花积分。称号还能选 8 款配色、4 种质感，并在左侧或右侧放一个迷你图标，名片、天梯档案和战力名片图片都会带上。', '「个人定制」里还可以花 1000 积分做一个定制消息气泡：上传背景图、角标贴纸或两者，选色调并调整遮罩强度，保存前可以同时看浅色和深色效果。', '创意工坊：在聊天里直接让 Yulor 画一款头像框、名片背景、消息气泡或称号并提交，内置工具 `manage_shop_workshop` 会自动送审。管理员通过后上架，在积分商店的「创意工坊」筛选里能看到全部成员作品；同一处的「我的创意工坊」可查看审核状态、销量和分成，也能撤回或下架。', '工坊作品每次改动都有版本号。已上架的作品提交新版后，旧版会继续上架，直到管理员通过。在卡片、「我的创意工坊」或管理列表点「历史版本」可以查看每一版；作者和管理员能回滚到旧版，回滚会生成新的版本号，历史不会丢。', '赠送积分：在积分商店顶部点「赠送积分」，选成员、填数量并确认。每笔 20 到 50000 积分，收取 5% 手续费，赠送后不能撤回；同一窗口可以查看最近的赠送和发放记录。'],
            en: ['Open Settings → Community, or press Shop at the top right of the leaderboard. The frame wardrobe offers follow-holidays, no frame, honor and commemorative frames, redeemed shop frames, or any of the holiday frames that are free for everyone.', 'Under Badges & showcase pick 1 badge beside your name, up to 3 card badges, 1 title and 1 card banner. Permanent achievements stay once unlocked; special and commemorative medals such as alpha or beta are granted by an admin.', 'In Marketplace and its comments, feedback and the leaderboard, open a member’s mini profile card to see their badges with the share of the team that holds them, and cheer them on.', 'Redeem frames, titles, banners and chat bubbles in the Points shop with your available points.', 'Chat bubbles come two ways: pick one of 10 free base themes under Settings → Personalization (6 plain colors plus follow-accent, frosted glass, terminal and warm paper), or equip a community bubble, which replaces the base theme and is what teammates see on your messages in a shared session.', 'Personal custom, at the top of the shop, lets you spend 1,000 points each on a title in your own words (2–16 characters) and a card banner from your own picture. Each has one slot: customizing again replaces it with no refund, and equipping or unequipping is free. A title can also take one of 8 palettes, one of 4 finishes, and a mini icon on its left or right; your card, ladder profile and shared card picture all show it.', 'Personal custom also offers a custom chat bubble for 1,000 points: upload a background, a corner sticker or both, pick a tint, set the scrim strength, and check the light and dark previews before saving.', 'Creative Workshop: ask Yulor in chat to draw and submit a frame, banner, bubble or title; the built-in `manage_shop_workshop` tool sends it for review. Once an admin approves it, it goes on the shelf, and the Workshop filter in the Points shop lists every member-made item. My Workshop, in the same place, shows review status, sales and royalties, and lets you withdraw or unlist a submission.', 'Every change to a workshop item gets a version number. When you submit a new version of a published item, the current one stays on the shelf until an admin approves. Versions on the card, in My Workshop or in the admin list shows each one; the creator and admins can roll back, which adds a new version number and keeps the history.', 'Gift points: press Gift points at the top of the Points shop, pick a member, enter an amount and confirm. Each gift is 20 to 50,000 points with a 5% fee and cannot be taken back. The same window lists recent gifts and grants.'],
        },
        tips: {
            zh: ['兑换只扣可用积分，不会减少天梯历史积分、等级或排名。', '持有人数不超过 15% 的勋章带金色边框。', '积分商店里有 9 款插画头像挂件和 3 款插画聊天气泡：橘猫和暹罗猫气泡会随文字长短拉伸，对峙猫气泡在四角各有一只小猫。', '宽屏会话里每条用户消息正文栏外侧会显示发送者的头像和头像框，让气泡与正文对齐；手机端或窄屏空间不足时自动隐藏，共享会话点名字或头像都可打开对方的迷你名片。不想显示可在「设置 → 个性化」关闭「显示发送者头像」。', '创意工坊统一定价：头像框、名片背景和称号 300 积分，消息气泡 500 积分。队友每兑换一次，作者获得 20% 分成（60 或 100 分），只计入可用积分，可在商店消费，不影响天梯积分、等级和排名。'],
            en: ['Redeeming spends available points only; ladder points, tier and rank never go down.', 'Badges held by 15% of the team or fewer get a gold rim.', 'The Points shop carries 9 illustrated avatar pendants and 3 illustrated chat bubbles: the orange cat and Siamese cat bubbles stretch with your text, and the rival cats bubble puts a small cat at each corner.', 'On wide screens, each user message shows its sender’s avatar and frame in the outer right margin so bubbles align flush with the transcript; narrow screens and phones hide it automatically, and in shared sessions tapping the avatar or sender name opens that member’s mini profile card. Turn it off with “Show sender avatar” under Settings → Personalization.', 'Workshop items have fixed prices: 300 points for avatar frames, card banners and titles, 500 for chat bubbles. Each teammate redemption pays the creator a 20% royalty (60 or 100 points) as spendable points only: they can be spent in the shop and never change ladder points, tier or rank.'],
        },
    },
    {
        id: 'community-plaza', category: 'team', audience: 'multi_account', icon: 'chatbox-ellipses-outline', action: 'feedback',
        title: { zh: 'Yulor社区与反馈：日常交流与产品反馈', en: 'Yulor Community & Feedback: chat and product feedback' },
        summary: { zh: '一个信息流里有两类帖子：日常交流和产品反馈。帖子和评论都带着部门与个人装扮。', en: 'One feed holds two kinds of post: everyday chat and product feedback. Posts and comments carry your department and your cosmetics.' },
        steps: {
            zh: ['从账户菜单打开「Yulor社区与反馈」。所有帖子在同一个信息流里，没有单独的版块页。', '用顶部的「全部 / 日常交流 / 产品反馈 / 精华 / 我的」筛选；选中「产品反馈」时，下面会多出状态和类型筛选。管理员关闭的帖子类型不会出现。', '点「发帖」，在表单顶部选「日常交流」或「产品反馈」，写标题和正文，最多附 6 张图片。产品反馈还要选类型，没发出的内容会自动存成草稿。', '帖子和每层评论都显示作者的部门、头像框、称号牌匾和勋章，点作者可以打开迷你名片；评论可以回复某一层，也可以删除自己的评论。'],
            en: ['Open Yulor Community & Feedback from the account menu. Every post is in one feed; there are no separate board pages.', 'Filter with All, Chat, Product feedback, Featured and Mine at the top. Picking Product feedback adds status and type filters below. A post type an admin has turned off does not appear.', 'Press New post, pick Chat or Product feedback at the top of the form, write a title and body, and attach up to 6 images. Product feedback also asks for a type, and what you have not sent is kept as a draft.', 'Posts and every comment floor show the author’s department, avatar frame, title plaque and badges; press the author to open their mini profile card. You can reply to a floor and delete your own comments.'],
        },
        tips: {
            zh: ['正文满 30 字或带图的日常交流帖计 15 生态积分，被设为精华再加 40，每获得一个赞加 6；生态积分计入天梯榜，也会变成积分商店的可用积分。', '置顶和精华由管理员设置；日常交流不显示管理员身份标签，只显示部门。「官方回复」只出现在产品反馈里。'],
            en: ['A chat post with 30 or more characters, or with a picture, earns 15 ecosystem points; being featured adds 40 and each like adds 6. Ecosystem points count on the leaderboard and become points you can spend in the Points shop.', 'Admins pin and feature posts. Chat posts show departments, never admin role labels. Official replies appear on product feedback only.'],
        },
    },
    {
        id: 'feedback', category: 'team', audience: 'multi_account', icon: 'chatbox-ellipses-outline', action: 'feedback',
        title: { zh: '提交产品反馈', en: 'Send feedback' },
        summary: { zh: '遇到问题或有想法，直接在产品里提，还能看到处理进度。', en: 'Report a problem or an idea inside the app, and follow what happens to it.' },
        steps: {
            zh: ['打开「Yulor社区与反馈」，选「产品反馈」，先搜索有没有人提过，有的话点「我也遇到」。', '没有就点「提反馈」，选好类型，写清现象和期望，可以附上截图。', '在「我的反馈」里查看状态和回复。'],
            en: ['Open Yulor Community & Feedback, pick Product feedback and search first. If someone has reported it, add your vote.', 'Otherwise press New feedback, choose a type, describe what happened and what you expected, and add screenshots.', 'Follow the status and replies under Mine.'],
        },
        tips: {
            zh: ['附带的环境信息只有版本、平台、主题、窗口尺寸和语言，不含会话内容。', '反馈在未被管理员认领或回复前，提出人可以随时编辑内容、增删截图或撤回删除。'],
            en: ['The attached details cover version, platform, theme, window size and language, never your conversations.', 'Before an admin picks up or replies to a report, the reporter can edit it, update screenshots, or withdraw it.'],
        },
    },
    {
        id: 'changelog', category: 'team', audience: 'all', icon: 'newspaper-outline', action: 'changelog',
        title: { zh: '更新日志', en: "What's new" },
        summary: { zh: '每个版本改了什么，一处看全。', en: 'What changed in each version.' },
        steps: { zh: ['点下方按钮，或在「设置 → 关于」里打开更新日志。', '遇到界面和以前不一样时，先看最近一版的说明。'], en: ['Use the button below, or open it from Settings → About.', 'When something looks different, check the latest entry first.'] },
    },
    {
        id: 'team-liaison', category: 'team', audience: 'multi_account', icon: 'people-outline',
        title: { zh: '同事 AI 互联', en: 'Colleague AI liaison' },
        summary: { zh: '想知道同事手上的进展，可以直接问对方的 AI；需要对方动手的事，会先请本人确认。', en: 'Ask a colleague’s AI how their work is going. Anything they would have to do waits for them to confirm first.' },
        steps: {
            zh: ['打开「自动化中心」，切到「AI 互联」。', '在「团队开放目录」里找到同事，点「发起互联」，或在某项工作旁直接提问；也可以在会话里让 AI 帮你问。', '收到需要确认的请求时，在「待我确认」里选择「让 AI 回复」并指定由哪个会话回答，或者自己回复、婉拒。', '「收到的互联」保留每一次应答，AI 自动回复过什么都能查到；对方的答复在「我发起的」和消息盒子里查看。'],
            en: ['Open Automation and switch to AI Liaison.', 'Find a colleague in Open directory and press Ask, or ask about one piece of their work. You can also have the AI in a chat ask for you.', 'When a request needs you, open Needs you and choose Let AI answer with the chat that should reply, or reply yourself, or decline.', 'Received keeps every answer, including what your AI sent on its own. Replies to you are under Sent and in Message Box.'],
        },
        tips: {
            zh: ['「自动只读应答」只让 AI 回答进度和结论，不会改动文件或执行操作；关掉后每次都由你确认。', '「开放工作摘要」只公开标题和简短进展，设为私密隔离或锁定的会话不会出现；不想公开时随时可以关闭。', '没有看到「AI 互联」时，可能是管理员在成员权限里关闭了它。'],
            en: ['Answer read-only questions lets the AI share progress and findings without changing files or running actions. Turn it off to confirm every request yourself.', 'Share work summaries publishes a title and a short status only. Private and locked chats never appear, and you can switch it off at any time.', 'If AI Liaison is missing, an administrator may have turned it off in member permissions.'],
        },
    },
    {
        id: 'shared-sessions', category: 'team', audience: 'multi_account', icon: 'share-social-outline',
        title: { zh: '共享会话', en: 'Shared sessions' },
        summary: { zh: '把一个会话开放给同事查看，也可以允许对方参与。', en: 'Let a colleague read a session, or take part in it.' },
        steps: {
            zh: ['打开会话菜单里的共享设置，选择成员。', '默认只读；需要时再分别允许发言、停止或单次审批。', '不再需要时，在同一处收回权限。'],
            en: ['Open sharing from the session menu and choose members.', 'Access is read-only by default. Allow sending, stopping or single approvals only when needed.', 'Withdraw access in the same place.'],
        },
        tips: { zh: ['共享会包含完整历史和会话附件，分享前先确认没有敏感内容。', '已保存的文件需要另外共享。'], en: ['Sharing includes the full history and attachments, so check for sensitive content first.', 'Saved files are shared separately.'] },
    },
    // ── Administration ───────────────────────────────────────────────────────
    {
        id: 'marketplace-policy', category: 'governance', audience: 'co_admin_plus', forSoleOwner: true, icon: 'storefront-outline', action: 'marketplace',
        title: { zh: '能力策略与生效人群', en: 'Capability policy and audience' },
        summary: { zh: '决定每项能力是强制、默认开启、可选还是停用，以及对哪些部门和成员生效。', en: 'Decide whether each capability is required, on by default, optional or off, and for whom.' },
        steps: {
            zh: ['在能力市场点「策略管理」。', '为每项能力选择全员必用、默认开启、成员可选或隐藏停用。', '点人群按钮，按部门或成员定向，也可以排除个别成员。', '保存前看一下预计命中人数，为 0 表示不会对任何人生效。', '成员共享的能力可由管理员（不含协管员）点「转为团队能力」，订阅者的开关和配置会一起迁移。'],
            en: ['Press Policy in the Marketplace.', 'Set each capability to required, default on, optional or disabled.', 'Press its audience button to aim it at departments or members, and to exclude people.', 'Check the number of matching members before saving. Zero means it applies to nobody.', 'An administrator (not a co-admin) can press Promote to Team on a shared item. Subscribers keep their switches and settings.'],
        },
        tips: { zh: ['选中上级部门会包含它的全部子部门。', '共用的密钥放在托管凭据里，成员看不到明文。'], en: ['Choosing a department includes everything below it.', 'Keep shared keys in managed credentials, where members never see them.'] },
    },
    {
        id: 'team-usage', category: 'governance', audience: 'co_admin_plus', icon: 'analytics-outline', action: 'usage',
        title: { zh: '团队用量分析', en: 'Team usage' },
        summary: { zh: '按成员、部门、模型和时间查看用量，找出异常和浪费。', en: 'See usage by member, department, model and time, and spot anything unusual.' },
        steps: {
            zh: ['从账号菜单打开仪表盘，先选时间范围。', '查看成员明细，按部门或角色筛选。', '需要留档时导出 CSV。'],
            en: ['Open the dashboard from the account menu and choose a period.', 'Look at members, filtered by department or role.', 'Export a CSV when you need a record.'],
        },
    },
    {
        id: 'feedback-triage', category: 'governance', audience: 'co_admin_plus', icon: 'checkmark-done-outline', action: 'feedback',
        title: { zh: '反馈分拣', en: 'Feedback triage' },
        summary: { zh: '给成员的反馈定状态、写说明，让提出的人知道进展。', en: 'Give each report a status and a note, so people know where it stands.' },
        steps: {
            zh: ['账号菜单上的数字是待处理反馈数。', '打开一条反馈，设为已确认、排期中、已修复或暂不处理。', '写一句说明，已修复的可以填上版本号，然后保存。'],
            en: ['The number in the account menu counts open reports.', 'Open a report and set it to confirmed, planned, resolved or will not fix.', 'Add a short note, and the version for resolved items, then save.'],
        },
    },
    {
        id: 'members', category: 'governance', audience: 'admin_only', icon: 'shield-checkmark-outline', action: 'members',
        title: { zh: '成员、角色与模型权限', en: 'Members, roles and model access' },
        summary: { zh: '审批新成员，分配角色，并限定每个人能用的设备、引擎和模型。', en: 'Approve new members, assign roles, and limit which devices, engines and models each may use.' },
        steps: {
            zh: ['在成员管理里处理待审批的账号，或邀请新成员。', '分配角色：成员使用，协管员管能力、用量和反馈，管理员管全部。', '进入成员详情，设置可用设备、引擎、模型和思考强度上限。', '成本高的模型可以设为仅执行节点可用。'],
            en: ['Approve waiting accounts or invite people under Members.', 'Members use Yulor, co-admins look after capabilities, usage and feedback, and admins manage everything.', 'Open a member to set devices, engines, models and the highest thinking effort.', 'Costly models can be limited to workers.'],
        },
        tips: { zh: ['离职或转岗时先停用账号，正在运行的访问会一并失效。', '「同族模型自动升级」默认开启：有新版本时换到同系列新版，不跨档位。要固定版本就关掉。', '同一岗位的权限可以存成「角色配置」：支持绑定钉钉部门（子部门覆盖父部门），关闭「新注册需人工审批」后新同事扫码即按部门自动开通；未绑定部门或非钉钉注册仍需人工审批。'], en: ['When someone leaves, disable the account first. Access in progress ends too.', 'Auto-upgrade model families is on by default: sessions move to a newer version of the same tier. Turn it off to pin versions.', 'Save job permissions as Role Profiles and bind DingTalk departments (child departments override parents). Turning off Require manual approval lets verified DingTalk sign-ups activate automatically by department while unmapped or non-DingTalk sign-ups still wait for approval.'] },
    },
    {
        id: 'pools', category: 'governance', audience: 'admin_only', icon: 'git-branch-outline', action: 'devices',
        title: { zh: '算力池、网络出口与并发', en: 'Compute pools, egress and concurrency' },
        summary: { zh: '把主机和订阅分给不同部门，并控制出口和同时运行的会话数。', en: 'Divide hosts and subscriptions between departments, and control egress and parallel sessions.' },
        steps: {
            zh: ['在设备设置里建立算力池，加入主机并绑定部门。', '为成员指定主算力池，没有指定的按部门继承。', '为主机选择网络出口，并锁定订阅与出口的对应关系。', '按主机内存设置会话并发上限，包含中枢和执行节点。'],
            en: ['Create pools in device settings, then add hosts and link departments.', 'Give members a main pool. Everyone else follows their department.', 'Choose an egress for each host and lock it to its subscription.', 'Set a session limit that fits the host’s memory. Hubs and workers count too.'],
        },
        tips: { zh: ['会话长时间不用就归档，可以释放并发名额和内存。'], en: ['Archive idle sessions to free slots and memory.'] },
    },
    {
        id: 'hosts', category: 'governance', audience: 'admin_only', forSoleOwner: true, icon: 'server-outline', action: 'devices',
        title: { zh: '宿主机与在线升级', en: 'Hosts and updates' },
        summary: { zh: '查看每台主机的状态，在线升级 Agent 和引擎。', en: 'Check each host and update its agent and engines online.' },
        steps: {
            zh: ['在「设置 → 设备与 Agent 升级」查看主机是否在线、版本和资源余量。', '有新版本时点「一键升级」，按提示完成。', '运行中的会话会平稳交接，不需要手动停止。'],
            en: ['Settings → Devices and agent upgrades shows whether each host is online, its version and free resources.', 'When an update is available, press Upgrade and follow the steps.', 'Running sessions are handed over. You do not need to stop them.'],
        },
        byOs: {
            macos: { steps: { zh: ['主机离线时，在那台机器上检查 `launchd` 服务：`launchctl list | grep com.yulor.agent`。'], en: ['If a host is offline, check its `launchd` service: `launchctl list | grep com.yulor.agent`.'] } },
            windows: { steps: { zh: ['主机离线时，在那台机器的「任务计划程序」里检查 `YulorAgentDaemon` 任务是否在运行。'], en: ['If a host is offline, check in its Task Scheduler that the scheduled task `YulorAgentDaemon` is running.'] } },
            linux: { steps: { zh: ['主机离线时，在那台机器上检查 `systemd` 服务：`systemctl --user status yulor-agent`。'], en: ['If a host is offline, check its `systemd` service: `systemctl --user status yulor-agent`.'] } },
        },
    },
    {
        id: 'community-switches', category: 'governance', audience: 'admin_only', icon: 'shield-checkmark-outline',
        title: { zh: '管理社区开关与纪念勋章', en: 'Manage community switches and medals' },
        summary: { zh: '按团队需要开关社区功能，授予内测、公测和周年等勋章。', en: 'Turn community features on or off and grant alpha, beta and anniversary medals.' },
        steps: {
            zh: ['打开「设置 → 社区功能 → 社区管理」。', '开关分别控制天梯排行榜、勋章与荣誉名片、积分商店、节日头像框、产品反馈、能力市场评论和社区综合广场，也可以一键全部开启或切到极简模式。', '在「特别与纪念勋章」里给成员授予或撤销勋章，也可以新建、编辑或删除自定义勋章。', '成员的创意工坊投稿会出现在「积分商店工作室」顶部的「创意工坊待审核」里：预览后点「通过」即按统一价上架，或「驳回」并可填写原因。删除已上架的工坊商品会全额退回买家积分，并收回作者已得的分成。', '「批量发放积分」可以向全部活跃成员或指定成员发放积分，确认按钮会写明人数和总数。发放的积分只能消费或转赠，不影响天梯积分、等级和排名。'],
            en: ['Open Settings → Community → Manage.', 'Switches control the leaderboard, badges and profile cards, the points shop, holiday frames, product feedback, Marketplace comments and the Community Plaza, with one-press enable-all and minimal mode.', 'Under Special & commemorative medals grant or revoke medals, and create, edit or delete custom ones.', 'Member submissions to the Creative Workshop appear under Workshop review queue at the top of the Points shop studio: preview each one, then Approve to shelve it at the fixed price, or Reject with an optional reason. Deleting a published workshop item refunds buyers in full and claws back the royalties its creator earned.', 'Bulk grant points gives points to all active members or to the ones you pick; the confirm button names how many people and how many points. Granted points can only be spent or gifted and never change ladder points, tier or rank.'],
        },
        tips: {
            zh: ['关闭功能只隐藏入口，不删除已有数据。'],
            en: ['Turning a feature off hides it and keeps its data.'],
        },
    },
];

/** The reader's desktop system; null on phones, tablets and anything unknown. */
export const detectWikiOs: (nav: Parameters<typeof detectDesktopOs>[0]) => WikiOs | null = detectDesktopOs;

export const WIKI_OS_OPTIONS: ReadonlyArray<{ value: WikiOs; label: string }> = [
    { value: 'macos', label: 'macOS' },
    { value: 'windows', label: 'Windows' },
    { value: 'linux', label: 'Linux' },
];

/** Writes `Mod+Shift+F` the way the rest of the app does: ⇧⌘F on a Mac, Ctrl+Shift+F elsewhere. */
export const resolveWikiKeys = (text: string, os: WikiOs): string =>
    text.replace(/Mod\+((?:(?:Alt|Shift)\+)*)([A-Z])/g, (_, extra: string, key: string) => formatShortcutChord(os === 'macos' ? 'meta' : 'control', {
        key: key.toLowerCase(), code: `Key${key}`, keyLabel: key, altKey: extra.includes('Alt'), shiftKey: extra.includes('Shift'),
    }));

/** The steps and tips one reader sees. */
export function resolveWikiArticle(article: WikiArticle, { zh, os, phone }: { zh: boolean; os: WikiOs; phone: boolean }): { steps: string[]; tips: string[] } {
    const read = (...parts: Array<WikiSteps | undefined>) => parts.flatMap((part) => (zh ? part?.zh : part?.en) ?? []).map((text) => resolveWikiKeys(text, os));
    const own = article.byOs?.[os];
    return { steps: read(article.steps, own?.steps), tips: read(own?.tips, article.tips, phone ? undefined : article.desktopTips) };
}

/** Whether the article reads differently on another system. */
export function isWikiOsAware(article: WikiArticle, phone: boolean): boolean {
    return Boolean(article.byOs) || [article.steps, article.tips, phone ? undefined : article.desktopTips].some((part) => part?.en.some((text) => text.includes('Mod+')));
}

/**
 * One category as it is laid out. On a phone, what a phone is good for comes first (and all of it
 * opens the guide), and what needs a computer is folded at the end.
 */
export function arrangeWikiCategory(articles: readonly WikiArticle[], category: WikiCategory, phone: boolean): { first: WikiArticle[]; main: WikiArticle[]; folded: WikiArticle[] } {
    const own = articles.filter((article) => article.category === category);
    if (!phone) return { first: [], main: own, folded: [] };
    const forPhone = articles.filter((article) => article.formFactor === 'phone' && (category === 'quickstart' || article.category === category));
    return {
        // Notifications first: without them nobody knows that something waits.
        first: [...forPhone].sort((a, b) => Number(b.id === 'push') - Number(a.id === 'push') || Number(b.id === 'review-queue') - Number(a.id === 'review-queue')),
        main: own.filter((article) => !article.formFactor),
        folded: own.filter((article) => article.formFactor === 'desktop'),
    };
}

export type WikiRole = 'member' | 'co_admin' | 'executive' | 'admin' | 'owner';

export interface WikiPermissions {
    /** `owner` runs a workbench without member accounts. */
    role: WikiRole;
    multiAccount: boolean;
    /** Engines this account may use; null when nothing limits it. */
    engines: readonly string[] | null;
}

/** Until the account is known, it counts as a plain member: showing too little is the safe mistake. */
export function resolveWikiPermissions(account: {
    loaded: boolean;
    accountId: string | null;
    role: string | null | undefined;
    isAdmin?: boolean;
    allowedEngines?: readonly string[] | null;
}): WikiPermissions {
    if (!account.loaded) return { role: 'member', multiAccount: false, engines: null };
    if (account.accountId === null) return { role: 'owner', multiAccount: false, engines: null };
    const role: WikiRole = account.isAdmin === true || account.role === 'admin'
        ? 'admin'
        : account.role === 'executive'
            ? 'executive'
            : account.role === 'co_admin'
                ? 'co_admin'
                : 'member';
    return { role, multiAccount: true, engines: (role === 'admin' || role === 'executive') ? null : account.allowedEngines ?? null };
}

function canSee(article: WikiArticle, permissions: WikiPermissions): boolean {
    if (article.requiresEngine && permissions.engines && !permissions.engines.includes(article.requiresEngine)) return false;
    switch (article.audience) {
        case 'all': return true;
        case 'multi_account': return permissions.multiAccount;
        case 'co_admin_plus': return permissions.role === 'co_admin' || permissions.role === 'admin' || (permissions.role === 'owner' && article.forSoleOwner === true);
        case 'admin_only': return permissions.role === 'admin' || (permissions.role === 'owner' && article.forSoleOwner === true);
        // An audience this version does not know stays hidden.
        default: return false;
    }
}

export const filterWikiArticles = (articles: readonly WikiArticle[], permissions: WikiPermissions): WikiArticle[] =>
    articles.filter((article) => canSee(article, permissions));

/** Every word has to appear somewhere in the article; hits in the title come first. */
export function searchWikiArticles(articles: readonly WikiArticle[], query: string, zh: boolean): WikiArticle[] {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return [...articles];
    const pick = (text: WikiText) => (zh ? text.zh : text.en).toLowerCase();
    const hits = articles.map((article) => {
        const title = pick(article.title);
        // Whatever system is showing, `systemctl` or `Ctrl+P` finds its article.
        const steps = WIKI_OS_OPTIONS.flatMap(({ value }) => Object.values(resolveWikiArticle(article, { zh, os: value, phone: false })).flat());
        const all = [title, pick(article.summary), ...steps].join('\n').toLowerCase();
        return { article, found: words.every((word) => all.includes(word)), inTitle: words.every((word) => title.includes(word)) };
    }).filter((hit) => hit.found);
    return [...hits.filter((hit) => hit.inTitle), ...hits.filter((hit) => !hit.inTitle)].map((hit) => hit.article);
}

export interface WikiCapabilityGroup {
    kind: MarketplaceKind;
    enabled: MarketplaceItemView[];
    /** Off, but this account can turn it on itself. */
    available: MarketplaceItemView[];
}

/**
 * What the Marketplace offers this account. Members only receive their own items; admins also
 * receive switched-off ones and ones aimed at others, which are not theirs to use.
 */
export function groupWikiCapabilities(items: readonly MarketplaceItemView[]): WikiCapabilityGroup[] {
    const own = items.filter((item) => item.policy !== 'disabled' && item.audienceMatched !== false);
    return (['mcp', 'skill', 'workflow', 'context'] as const).map((kind) => ({
        kind,
        enabled: own.filter((item) => item.kind === kind && item.enabled),
        // Shared community items number in the hundreds; the Marketplace is the place to browse those.
        available: own.filter((item) => item.kind === kind && !item.enabled && !item.locked && item.scope !== 'community'),
    }));
}
