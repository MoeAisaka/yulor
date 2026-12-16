<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/i18n/yulor-hero-dark-zh-Hans.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/i18n/yulor-hero-light-zh-Hans.svg" />
  <img src="brand/i18n/yulor-hero-light-zh-Hans.svg" alt="Yulor · 悠络 — 面向 Claude Code、OpenAI Codex 与 Antigravity 的自架工作台" width="100%" />
</picture>

<h3>一个自托管控制台，统管全部机器上的 Claude Code、Codex 与 Antigravity。</h3>

<p><strong>零订阅抽成</strong> · <strong>程式码 100% 留本地 + E2EE</strong> · <strong>跨 CLI 总控/节点编排</strong> · <strong>30 秒 Docker 一键部署</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="GitHub Star 数" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="最新版本" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="GHCR Docker 映像档" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="CI 状态" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="MIT 授权条款" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/介面语言-11_种语言-4f46e5?style=flat-square" alt="11 种介面语言" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 30 秒速启</strong></a> ·
  <a href="#who-is-it-for">👥 适用对象</a> ·
  <a href="#highlights">✨ 核心亮点</a> ·
  <a href="#comparison">⚖️ 选型对比</a> ·
  <a href="#how-it-works">🏗️ 架构原理</a> ·
  <a href="#sharing-and-privacy">🛡️ 安全与隐私</a> ·
  <a href="#documentation">📚 文档</a>
</p>

<p id="languages">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文（台灣）</a> ·
  <a href="README.zh-HK.md">繁體中文（香港）</a> ·
  <a href="README.zh-MO.md">繁體中文（澳門）</a> ·
  <strong>简体中文（新加坡）</strong><br />
  <a href="README.ja.md">日本語</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ru.md">Русский</a>
</p>

<p>
  <sub>原名 <strong>LMC / Link my Cli</strong>（<code>lmc-workspace</code>）—— 同一专案与完整历史，既有指令与设定维持相容（<a href="docs/branding.md">更名说明</a>）。</sub>
</p>

</div>

---

程式码、储存库与既有的 **Claude Code、OpenAI Codex、Antigravity** 订阅始终留在你自己的主机上；你可以在任意浏览器或手机上接续工作阶段、编排多 Agent 团队，并运行 24/7 定时巡检。

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-ui-showcase-dark-zh-Hans.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-ui-showcase-light-zh-Hans.png" />
    <img src="docs/images/i18n/yulor-ui-showcase-light-zh-Hans.png" alt="Yulor 真实 Web 工作台界面截图：侧栏展示三台在线设备与 Claude Code / Codex / Antigravity 会话，主视图呈现折叠工具执行摘要、语法高亮代码回复与统一模型/思考/权限输入框" width="100%" />
  </picture>
  <p><sub>Yulor 真实 Web 界面实拍（浅色与深色双主题）—— 多机在线侧栏、三引擎会话、折叠执行步骤与统一模型/思考/权限输入框（脱敏示范资料）。</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-bento-dark-zh-Hans.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-bento-light-zh-Hans.png" />
    <img src="docs/images/i18n/yulor-bento-light-zh-Hans.png" alt="Yulor 三大核心支柱全景：订阅/规则与团队隔离治理、跨 CLI 多 Agent 协作与 24/7 例程、多端接续与执行边界监控" width="100%" />
  </picture>
</div>

---

<a id="who-is-it-for"></a>
## 👥 适合谁使用

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h3>🖥️ 多机多引擎开发者</h3>
      <p><em>一台工作台统管所有主力机</em></p>
      <ul>
        <li>统一驾驭 Mac / Linux / Windows 三引擎</li>
        <li>总控派发平行 Worker 与 Worktree 隔离</li>
        <li>各装置独立配额检视，原地跨机迁移工作阶段</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 远端与行动操控者</h3>
      <p><em>离开电脑也能顺手推进</em></p>
      <ul>
        <li>手机、平板与浏览器免安装无缝接续</li>
        <li>看 Diff、行内批注方案、点选预览改 UI</li>
        <li>一键接管共用 PTY 终端机，24/7 定时值守</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>🛠️ 多机极客与团队共享协作</h3>
      <p><em>个人多机与团队共享宿主机全能开源</em></p>
      <ul>
        <li>多账号邀请与共享宿主机硬隔离，零授权墙、零人数上限</li>
        <li>4 角色能力市场：MCP、Skills、工作流、固定上下文与盲托管密钥</li>
        <li>宿主机网络穿透（FRP/Tailscale/Cloudflare）、Webhook 触发器、免密 LAN SSH 与零凭证轻伴侣</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **完整开源版（MIT · 零授权墙）**：本仓库以 MIT 许可证完整开放 **Yulor 全部能力**，无授权墙、无坐席上限（默认不限并发 `0/0/0`）——包含跨机器三 CLI 总控（默认总控模式、回报与验收全收拢的工位呼吸卡、CLI/额度/并发感知按需选型与自动归档/定时保活）、统一成员头像侧栏与手机工作台工具箱、多成员账号（管理员 / 协管员 / 成员）与共享宿主机隔离、全新品牌 Squircle 四角色能力市场（含统一四栏状态条与盲托管密钥）、全站 Lucide `1.75px` 纯 SVG 图标、微光泽 SVG 进度环任务卡、Brotli/`immutable` 零闪烁极速首屏、宿主机网络穿透、Webhook 触发器、隔离浏览器设计模式、行内 Diff 审阅、自定义 CLI 引擎、局域网免密 SSH 与可选一键安装零凭证轻伴侣（Yulor Companion）。

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **`v2.10.29` 里程碑新特性（`Agent 1.2.279`）**：**纯开源通用 OIDC / OAuth2 单点登录与统一登出**（零依赖 `node:crypto` 非对称 JWKS 验签、PKCE S256、`end_session_endpoint` 统一登出回跳、`LMC_OIDC_*` 预设与管理端热配置，与账号密码和钉钉登录无缝共存）、**动态算力集群故障自愈与成员右键跨机迁移**（集群出口持续异常自动排空与 90 秒僵死回合保护、僵尸并发记录惰性回收、宿主机网络亲和标签，以及成员自有共享/集群会话右键「迁移到其他设备」）、**Yulor Companion v1.6.0 与内网本地加速**（15 分钟保活隧道复用池、轻量 OS 自拉起、`127.0.0.1` 本机端口白名单 HTTP 代理、默认常用工作区记忆、多成员 SHA-256 隔离与可选 `$DATA_DIR/assets/` 局域网加速）、**能力市场 MCP 在线探活、三引擎长会话热刷新与最新 CLI 适配**（固定解析 IP 防 DNS 重绑定/SSRF 探活、服务端重启 MCP 保活、5 分钟节流目录热刷新、Antigravity 1.5.31 ACP `/usage` 与上下文直通、Codex 动态 `isDefault` 默认模型、Claude 2.1.347+ 后台任务边界加固及同账号跨机历史记录直读），以及**安全交互式 HTML 预览与界面精修**（默认零同源交互沙盒并可切静态、11 语种待审批页重构、侧栏额度零滞后展开与同色系发送打勾衔接）。

### ✨ 核心体验动图速览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="⚡ 动态算力集群与优雅排空" width="100%" /><br />
      <sub><strong>⚡ 动态算力集群与优雅排空</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/workbench-stage-review.webp" alt="🧭 右侧工作台、批注与上下文" width="100%" /><br />
      <sub><strong>🧭 右侧工作台、批注与上下文</strong></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/smart-file-delivery.webp" alt="📦 智能文件交付与远程目录保存" width="100%" /><br />
      <sub><strong>📦 智能文件交付与远程目录保存</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="📊 2×2 额度卡、动效与企业 SSO" width="100%" /><br />
      <sub><strong>📊 2×2 额度卡、动效与企业 SSO</strong></sub>
    </td>
  </tr>
</table>
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ 核心亮点

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ AI 订阅、执行机与用户统一管理</h3>
      原生纳管 <strong>Claude Code</strong>、<strong>Codex</strong> 与 <strong>Antigravity</strong>（macOS / Linux / Windows），按机器配置多订阅槽位并基于真实账本统计 5 小时/月历配额；多账号默认私密，支持细粒度权限、邀请范本与管理员按账号检视。
    </td>
    <td width="50%" valign="top">
      <h3>📚 全域规则、Skills、上下文与知识库治理</h3>
      在执行机端集中维护团队全域规则、Skills、结构化上下文与外部记忆/知识库（MCP），免去各成员重复配置；共用装置通过<strong>主机端记忆体策略代理硬隔离</strong>各账号 MCP 与记忆空间，屏蔽主机 <code>.mcp.json</code> 与全域技能。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 跨 CLI 互通、总控/节点分工与会话协作</h3>
      打通三大 CLI 引擎实现显式结构化上下文接力；总控工作阶段可跨机派发并行执行节点（自动启用<strong>原生 Git Worktree 隔离</strong>），配合持久化内部邮件与关联记录查阅自主协同，并支持 <strong>24/7 守护程序定时例程</strong>。
    </td>
    <td width="50%" valign="top">
      <h3>🎨 开箱易用 WebUI 与深度审阅工作台</h3>
      告别 SSH/tmux，浏览器即享实时应用预览（<strong>点击元素发送 UI 视觉批注</strong>）、结构化方案逐段批注、双向互动画布、<strong>双工作阶段分屏</strong>、讯息分岔、富文字复制与分享图、<strong>11 种语种</strong>与 4 套主题，以及 4K@120Hz 后台自动静默节能。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 多终端无缝接续与原地跨机迁移</h3>
      电脑、平板与手机浏览器零安装随时切入同一工作阶段，程式码与进程始终留在执行机原地运行不断线；支持一键接管<strong>共用 PTY 终端机</strong>（OAuth/2FA）与加密档案限时外链，并可将活跃工作阶段与分支<strong>原地跨机迁移</strong>。
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ 工作阶段执行边界监控与 30 秒一键部署</h3>
      实时监控权限级别、上下文占用、无进展看门狗、档案快照与按块复原；共用装置自动锁定高危复原与原生终端机，叠加客户端 E2EE 与零入站端口；预构多架构 Docker + 可选 <strong>Caddy 自动 HTTPS</strong> + 单行 <code>yulor connect</code> 30 秒上线。
    </td>
  </tr>
</table>

<details>
<summary>展开完整能力矩阵明细表（7 大能力域 · 20 项明细）</summary>

<br />

| 能力域 | 核心功能 | 关键细节与机制 | 覆盖范围 |
|---|---|---|---|
| **资源与账号治理** | **AI 订阅与执行机统一纳管** | 原生接入 Claude Code、OpenAI Codex、Google Antigravity，自动发现各机可用模型、支持单机多订阅槽位与多台执行服务器集中管理 | `macOS · Linux · Win` |
| **资源与账号治理** | **多账号与细粒度权限** | 账号资料默认私密，按 `read` / `send` / `stop` / `approve` / `configure` 显式授权，配邀请预设授权范本、管理员按账号分组与 PIN 锁 | `多用户中心` |
| **资源与账号治理** | **真实配额与用量分析** | 基于 CLI 本地真实账本聚合 5 小时官方视窗、月历热图、按模型/机器 Token 统计与快取命中率（不做虚构费用估算） | `多机聚合 · 按账号` |
| **规则与知识治理** | **全域规则、Skills 与知识库管理** | 在执行机端集中维护团队全域规则（`AGENTS.md`）、Skills、结构化上下文与外部记忆/知识库 MCP，团队成员开箱复用无需本机折腾 | `团队集中 · 跨机同步` |
| **规则与知识治理** | **主机端 MCP 与记忆硬隔离** | 共用执行机经主机端记忆体策略代理按账号隔离 MCP 与外部记忆（fail-closed，屏蔽主机 `.mcp.json` 与全域技能），严防凭据与知识串线 | `共用装置强制` |
| **跨 CLI 与节点协作** | **跨 CLI 上下文互通接力** | 打破单一厂商限制，同一任务链可在 Claude Code、Codex、Antigravity 间流转（如出方案 → 编码 → 复审），传递显式结构化交接上下文 | `Claude · Codex · Agy` |
| **跨 CLI 与节点协作** | **总控 / 执行节点分工（Hub / Worker）** | 总控工作阶段通过 `spawn_worker` / `assign_task` / `await_report` / `review_report` 跨机派单，执行节点在隔离 Git worktree 并行开发并集中验收 | `跨机 · 并行多工` |
| **跨 CLI 与节点协作** | **工作阶段间可靠通信与记录查阅** | 持久化跨工作阶段/跨机内部邮件投递与自动唤醒，支持只读拉取关联工作阶段记录（`list_sessions` / `send_to_session` / `read_session_transcript`） | `全引擎 · 持久化` |
| **跨 CLI 与节点协作** | **24/7 守护程序例程（Routines）** | Cron 排程与事件例程在执行机守护程序持续运行（关掉浏览器照跑），CAS 原子防重跑，产出自动进入审查队列并推送通知 | `无人值守 · 24/7` |
| **多端接续与终端机** | **多终端零安装无缝接续** | 桌面、平板与手机浏览器随时打开同一工作阶段，程式码与进程始终留在执行机持续运行，切端不丢状态、不迁档案 | `桌面 / 移动 Web` |
| **多端接续与终端机** | **原地跨机迁移** | 将活跃工作阶段与分支原地迁往另一台在线执行机无缝接续，内置 5 级自动工作区同步（干净推送 / 本地提交 / 补丁中继） | `跨机器 · 跨 OS` |
| **多端接续与终端机** | **实时应用预览与视觉批注** | 分屏直连执行机本地开发服务器，支持 E2EE 远程画面快照与点击页面元素回传精确 UI 修改意见给 Agent | `桌面 / 移动 Web` |
| **多端接续与终端机** | **共用 PTY 互动终端机** | 网页端一键接管原生互动终端机完成 OAuth、双重验证、SSH 或人工干预，完成后顺畅交还 Agent 继续执行 | `自有装置 · Web` |
| **易用 WebUI 与审阅** | **方案批注、画布与审查队列** | 具版本号的结构化方案行内逐段批注、双向 HTML 互动画布（`window.lmc.submit`）以及跨工作阶段统一的审查队列收件箱 | `全端 Web` |
| **易用 WebUI 与审阅** | **双工作阶段分屏与节点分岔** | `Alt + 点击` 任意双工作阶段并排对照或并行处理；从任意历史节点分岔（Fork）新工作阶段，支持划选引用与侧边追问 | `桌面 Web` |
| **易用 WebUI 与审阅** | **富文字复制、分享图与复盘** | 一键复制保留排版的富文字（直贴 Notion / Word / 飞书）、高清长图分享卡、`Cmd/Ctrl+F` 搜寻及工作复盘（Reflect） | `全端 Web` |
| **易用 WebUI 与审阅** | **加密档案交付与限时外链** | Agent 通过 `publish_file` / `share_file` 交付持久化加密产物，支持站内浮窗直览与按需生成带有效期的匿名下载外链 | `E2EE · 全端 Web` |
| **执行边界与安全** | **工作阶段执行边界监控与看门狗** | 按工作阶段细控权限级别与高危操作审批，实时观测上下文占用/耗时与无进展看门狗（no-progress detection），共用装置自动锁定破坏性复原与原生终端机 | `全引擎 · 实时监控` |
| **执行边界与安全** | **档案快照与按块复原** | 每次档案变更自动留存检查点（Checkpoint），支持 Diff 审阅与按修改块（per-hunk）精准撤销或整轮安全复原 | `全引擎 · Git 仓库` |
| **执行边界与安全** | **E2EE、一键部署与高刷节能** | 客户端加密 + 零入站反向 RPC；预构 GHCR Docker + 可选 Caddy 自动 HTTPS + 单行 `yulor connect`；11 语种、4 套主题与 4K@120Hz 后台自动静默 | `100% 自托管` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ 选型对比

| | 终端直跑 CLI | 桌面 AI IDE | 云端 SaaS | **Yulor（自托管）** |
|---|---|---|---|---|
| **订阅与算力治理** | 散落各机手动管 | 绑定单机席位 | 云端算力 + 抽成 | **AI 订阅、执行机与成员统一纳管（零抽成）** |
| **规则与知识库** | 本机各自维护 | 单机工作区 | 厂商云端托管 | **全域规则/Skills/知识库集中维护 · 账号硬隔离** |
| **跨 CLI 与协作** | 单工作阶段孤岛 | 单人单引擎 | 单一厂商 | **三引擎互通 · 总控/节点分工 · 工作阶段通信** |
| **WebUI 与多端接续** | 仅 SSH / tmux | 绑定桌面 | 网页优先 | **易用全功能 Web · 多端无缝接续 · 原地迁移** |
| **执行边界与安全** | 无统一围栏 | 本地人工盯屏 | 源码上云 | **边界监控/审批 · 共用安全锁 · E2EE 留本地** |
| **无人值守自动化** | 关终端即断 | 需保持前景 | 额外计费 | **24/7 守护例程 · CAS 防重跑 · 审查队列** |

> [!NOTE]
> 程式码储存库、运行环境与 CLI 订阅均保留于执行主机本机。切换浏览器不会搬移本机档案或程序；跨引擎交接传递的是明确结构化任务脉络。

---

<a id="quick-start"></a>
## 🚀 快速开始

仅需伺服器 **Docker**、执行主机 **Node.js 20+** 与任意现代浏览器。

### 1. 启动中心

```sh
# 推荐：交互式傻瓜引导部署向导（环境/网络/数据库全引导，也可打开 docs/setup-wizard.html）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh

# 本机 30 秒试玩（http://localhost:4193）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# 公网网域自动 HTTPS（内建 Caddy + Let's Encrypt）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> 自动拉取 `ghcr.io/moeaisaka/yulor:latest`、启动 MySQL 8.4 并完成资料库迁移。打开输出网址即可在网页建立首个管理员帐号（公网 HTTPS 需填入脚本输出或 `docker compose logs yulor` 的一次性权杖）。

<details>
<summary>其他方式：独立 Compose 档案或原始码建置</summary>

复制 [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) 与 [`.env.example`](deploy/docker/.env.example)，或从原始码建置：

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

详见[部署指南](deploy/lmc/README.zh-CN.md)。

</details>

### 2. 接入执行主机

```sh
# macOS / Linux（Node.js 20+）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com
```

```powershell
# Windows（PowerShell）
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

本机试玩时将 `https://yulor.example.com` 替换为 `http://localhost:4193`。

> [!IMPORTANT]
> 请先在执行主机安装并登入所需 CLI 引擎——**Yulor 不替代模型厂商帐号或订阅。**

### 3. 开始使用

打开浏览器即可发起工作阶段，或从终端机启动：

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor doctor          # 检查 Agent、引擎与连线状态
yulor connect <url>   # 重连或切换中心
```

<sub>提示：<code>npm i -g happy</code> 安装的是上游软体，而非 Yulor。</sub>

<details>
<summary>升级、新增帐号与选用 <code>.env</code> 设定</summary>

Docker 部署运行 `docker compose pull && docker compose up -d`，原始码部署重跑 `deploy/lmc/up.sh https://lmc.example.com`；新增本机帐号运行 `deploy/lmc/up.sh --add-account`。

| `.env` 变数 | 用途 |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | 浏览器访问的规范 HTTPS 网址（含非预设埠号）。 |
| `LMC_FILE_SHARE_ORIGIN` | 选用的独立外部下载连结网域。 |
| `LMC_TRUSTED_PROXIES` | 允许传递转发标头的反向代理 IP 或网段。 |

请定期备份资料库、档案储存与 `LMC_MASTER_KEY`（并与资料库备份分开保管）。

</details>

---

<a id="how-it-works"></a>
## 🏗️ 工作原理

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="概念示意图：多端浏览器经由自架 Yulor 中心连接多台执行主机" width="100%" />
  </picture>
  <p><sub>概念示意图（浅色与深色双版），下方向量图为实际系统拓扑。</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-architecture-dark-zh-Hans.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-architecture-light-zh-Hans.svg" />
    <img src="docs/images/i18n/yulor-architecture-light-zh-Hans.svg" alt="Yulor 系统架构图：浏览器工作台透过 HTTPS 与 WebSocket 连接自架中心，中心透过出站反向 RPC 调度执行主机 Agent" width="100%" />
  </picture>
</div>

- **执行主机零入站埠号**：装置 Agent 主动出站建立反向 RPC，仅需中心可访问。
- **职责清晰分层**：工作阶段记录与加密档案留在中心（来源主机离线仍可查看下载），专案程式码始终留在本机。

<details>
<summary>文字 Mermaid 图与互动式架构图解</summary>

```mermaid
flowchart TB
    users["用户 · 独立帐号"] <--> browser["浏览器工作台 · 桌面 / 平板 / 手机"]
    browser <-->|HTTPS + WebSocket| centre["自架 Yulor 中心"]
    centre <--> storage[("工作阶段 / 任务记录与加密档案储存")]
    agent["执行主机 · Yulor 装置 Agent"] <-->|出站连线 + 反向 RPC| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["专案档案 · 工具 · 模型服务"]
    cli -. "按需设定的工具" .-> memory[("外部记忆服务")]
```

可本机打开的互动图解：[整体架构](docs/diagrams/architecture.html)、[工作阶段启动](docs/diagrams/spawn-session.html)、[加密流程](docs/diagrams/encryption.html)，以及[后端架构](docs/backend-architecture.md)与[CLI 架构](docs/cli-architecture.md)。

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ 安全与隐私

- **分级授权与主机端硬隔离**：所有资源显式共用（`read` / `send` / `stop` / `approve` / `configure`），管理员无隐式读权；多人共用执行主机时由主机代理在记忆体隔离各帐号 MCP 与记忆空间（fail-closed），共用装置自动锁定高风险复原与 PTY 终端机。
- **用户端 E2EE**：工作阶段内容与档案分片在用户端加密后上传，帐号根金钥由 `LMC_MASTER_KEY` 保护（**中心维运者位于信任边界内**），详见[加密说明](docs/encryption.md)。
- **100% 自架控制面**：不依赖 Happy 中继、强制 App 或上游语音／推送／遥测；Yulor 权限不替代作业系统沙箱。

<details>
<summary>相容性与边界说明</summary>

- **浏览器优先**：Web 工作台是主用户端；原生 iOS / Android / Tauri 分发需替换为自有签章。
- **执行主机需在线**：关闭浏览器不影响 Agent 运行，主机休眠或关机时任务暂停。
- **隔离外部服务**：共用资料库或记忆端点需在对应外部系统内独立控权。
- **历史相容**：部分内部栏位保留 `happy` 命名；旧指令 `yulor gemini` 已弃用，请改用 `yulor agy`。

</details>

<a id="documentation"></a>
## 📚 文档索引

| 主题 | 指南 |
|---|---|
| **安装、部署与升级** | [简体中文](deploy/lmc/README.zh-CN.md) · [English](deploy/lmc/README.md) |
| **协定与工作阶段事件** | [线协定](docs/protocol.md) · [工作阶段协定](docs/session-protocol.md) |
| **加密与金钥管理** | [加密说明](docs/encryption.md) |
| **架构与扩展** | [后端架构](docs/backend-architecture.md) · [CLI 架构](docs/cli-architecture.md) · [多进程模式](docs/multi-process.md) |
| **模型、邮件与配额** | [模型侦测](docs/model-discovery.md) · [可靠邮件](docs/reliable-agent-mail.md) · [无进展诊断](docs/engine-no-progress.md) · [配额采集](docs/account-quota.md) |
| **参与贡献** | [贡献指南](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>储存库目录结构</summary>

| 路径 | 职责 |
|---|---|
| `packages/lmc-app` | Expo / React Native Web 工作台与用户端加密。 |
| `packages/lmc-server` | Fastify + Socket.IO 中心服务、Prisma/MySQL、权限与档案 API。 |
| `packages/lmc-cli` | 装置守护程序、引擎封装、档案交付、编排与邮件工具。 |
| `packages/lmc-wire` | 共用协定 Schema 与契约定义。 |
| `deploy/docker` &amp; `deploy/lmc` | 独立 Docker Compose（含选用 Caddy HTTPS）与原始码部署脚本。 |
| `packages/codium` | 实验性桌面整合。 |

</details>

---

<div align="center">
  <p>
    <strong>如果 Yulor 帮你顺畅统管了多台机器或团队的 AI 工作流，欢迎点一颗 ⭐ Star 支持！</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="GitHub Star 数" /></a>
  </p>
  <p>
    Yulor 于 2026 年 9 月自 <a href="https://github.com/slopus/happy">Happy</a> 分支演进而来，作为独立的多引擎自架协作工作台持续迭代。<br />
    基于 <a href="LICENSE">MIT 授权条款</a> 开源。
  </p>
</div>
