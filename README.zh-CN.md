<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/i18n/yulor-hero-dark-zh-Hans.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/i18n/yulor-hero-light-zh-Hans.svg" />
  <img src="brand/i18n/yulor-hero-light-zh-Hans.svg" alt="Yulor · 悠络 — 面向 Claude Code、OpenAI Codex 与 Antigravity 的自托管工作台" width="100%" />
</picture>

<h3>一个自托管控制台，统管全部机器上的 Claude Code、Codex 与 Antigravity。</h3>

<p><strong>零订阅抽成</strong> · <strong>代码 100% 留本地 + E2EE</strong> · <strong>跨 CLI 主控/节点编排</strong> · <strong>30 秒 Docker 一键部署</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="GitHub Star 数" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="最新版本" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="GHCR Docker 镜像" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="CI 状态" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="MIT 许可证" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/界面语言-11_种语言-4f46e5?style=flat-square" alt="11 种界面语言" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 30 秒速启</strong></a> ·
  <a href="#who-is-it-for">👥 适用人群</a> ·
  <a href="#highlights">✨ 核心亮点</a> ·
  <a href="#comparison">⚖️ 选型对比</a> ·
  <a href="#how-it-works">🏗️ 架构原理</a> ·
  <a href="#sharing-and-privacy">🛡️ 安全与隐私</a> ·
  <a href="#documentation">📚 文档</a>
</p>

<p id="languages">
  <a href="README.md">English</a> ·
  <strong>简体中文</strong> ·
  <a href="README.zh-TW.md">繁體中文（台灣）</a> ·
  <a href="README.zh-HK.md">繁體中文（香港）</a> ·
  <a href="README.zh-MO.md">繁體中文（澳門）</a> ·
  <a href="README.zh-SG.md">简体中文（新加坡）</a><br />
  <a href="README.ja.md">日本語</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ru.md">Русский</a>
</p>

<p>
  <sub>原名 <strong>LMC / Link my Cli</strong>（<code>lmc-workspace</code>）—— 同一项目与完整历史，既有命令与配置保持兼容（<a href="docs/branding.md">更名说明</a>）。</sub>
</p>

</div>

---

代码、仓库与已有的 **Claude Code、OpenAI Codex、Antigravity** 订阅始终留在你自己的机器上；你可以在任意浏览器或手机上接续会话、编排多 Agent 团队，并运行 24/7 定时巡检。

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-ui-showcase-dark-zh-Hans.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-ui-showcase-light-zh-Hans.png" />
    <img src="docs/images/i18n/yulor-ui-showcase-light-zh-Hans.png" alt="Yulor 真实 Web 工作台界面截图：侧栏展示三台在线设备与 Claude Code / Codex / Antigravity 会话，主视图呈现折叠工具执行摘要、语法高亮代码回复与统一模型/思考/权限输入框" width="100%" />
  </picture>
  <p><sub>Yulor 真实 Web 界面实拍（浅色与深色双主题）—— 多机在线侧栏、三引擎会话、折叠执行步骤与统一模型/思考/权限输入框（脱敏演示数据）。</sub></p>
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
        <li>总控派发并行 Worker 与 Worktree 隔离</li>
        <li>各机独立配额视图，活会话原地跨机迁移</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 远程与移动操控者</h3>
      <p><em>离开电脑也能顺手推进</em></p>
      <ul>
        <li>手机、平板与浏览器零安装无缝接续</li>
        <li>看 Diff、行内批注方案、点选预览改 UI</li>
        <li>一键接管共享 PTY 终端，24/7 定时值守</li>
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
> **全功能慷慨开源版（MIT）**：本仓库以 **MIT 协议完整开源全套能力**，**无授权墙、无坐席上限**（个人宿主机默认不限并发 `0/0/0`）——内置多机三 CLI 中枢（默认即中枢、汇报与验收全收拢的「工位呼吸卡」、CLI/额度/并发感知按需选型与自动归档/定时保活）、统一成员与头像侧边栏、手机端顶栏工作台工具箱、多账号（管理员 / 协管员 / 成员）与共享宿主机硬隔离协作、全新视觉 4 角色能力市场（品牌 Squircle 图标墙、统一四栏状态条与盲托管密钥）、全站 Lucide `1.75px` 纯 SVG 图标体系、微光泽 SVG 进度环内联任务卡、Brotli/`immutable` 外网极速零闪烁首屏、宿主机网络穿透、Webhook 触发器、隔离浏览器 Design Mode、内联 Diff 逐行批注、`yulor.yaml` Worktree、自定义 CLI 引擎、局域网免密 SSH 与可选一键安装零凭证客户机轻伴侣（Yulor Companion）。

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **`v2.10.213` 里程碑新特性（`Agent 1.2.359`）**：**「Yulor 决策台」融合拓扑与单周期连贯流光**（顶部命令面板融合全员部门工位、实时并发/Token 吞吐/实时流量指标与数字员工工位，三层级联纯 GPU 单周期接力流光连线，支持非 Agent 内网节点硬件遥测、多中心实时流量联邦与高管机密隔离盾牌徽章）、**无缝语音指挥毛玻璃悬浮 HUD 与钉钉双语音能力**（输入框单入口合一、指令/听写即时切换、输入框上方自动避让居中磨砂 HUD、快问内联语音，以及钉钉单聊空转写 Whisper 兜底与 OGG 语音条回复）、**数字员工独立非人类服务账号、动态花名册与会话顶部「群组协同头像栈」**（每名专员独立 `__specialist__<id>` 服务账号彻底隔离登录与个人侧边栏，支持双锁只读团队共享记忆、无头巡检自动结单守卫、人类会话首轮自动注入在线专员花名册与主动触发 `team_specialist` / `team_liaison` 协同准则，并在会话顶栏像群聊一样动态挂出参会数字员工与同事头像栈）、**资源中心泛域名每应用独立 Origin 隔离托管与微应用沙箱**（支持 `.zip` 静态项目包与受 ACL 保护的内网应用反代，60 秒一次性票据 + 单应用 Cookie 双重同源隔离、按权限过滤的评论 `@提及` 与 `--internal` 零出网 Docker 沙箱脚本）、**并发加固团队 Figma Bridge 与能力市场权限治理面板**（纯 MIT 容器化插件桥接、HMAC 口令鉴权、多只读副本负载均衡 + LRU/Single-Flight 缓存合并 + FIFO 串行写队列、个人频道双锁隔离、预配置插件 `.zip` 一键打包下载与可视化策略/审计面板），以及 **Agent `1.2.359` 与体验打磨**（LAN SSH/Companion 隧道加固、成员侧栏额度提示器、高分屏无缝 `<canvas>` 九宫格气泡、空框回车预测发送/队列插队及自动均衡引擎授权预过滤）。
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ 核心体验动图速览

<table>
  <tr>
    <td width="44%" valign="middle">
      <h3>⚡ 动态算力集群、出口自愈排空与成员跨机迁移</h3>
      <p>新建会话选择<strong>自动 · 算力集群</strong>即可按额度余量、周限重置时效、并发上限、出口状态与宿主机网络标签自动择优分发；每轮通过 <strong>AES-256-GCM 增量同步仓</strong>实时留存原生线程，出口故障自动排空并支持成员右键自主跨设备迁移，<strong>零回合丢失</strong>。</p>
    </td>
    <td width="56%" valign="middle">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="Yulor 动态算力集群演示：综合额度、并发、出口与重置时效自动评分调度，节点撤权后无感排空迁移" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="56%" valign="middle">
      <img src="docs/images/features/workbench-stage-review.webp" alt="Yulor 右侧三页签工作台演示：文件浏览、Markdown 批注评审、执行节点状态与上下文窗口分项明细" width="100%" />
    </td>
    <td width="44%" valign="middle">
      <h3>🧭 右侧三页签工作台、文档批注与上下文透视</h3>
      <p>在会话右侧直接切换<strong>文件 / 改动 / 执行节点</strong>三页签，支持 <strong>Markdown 批注评审</strong>一键发给 Agent 修改、Office / PDF / SVG / HTML 原生预览、多节点并行复审状态监控，以及<strong>上下文分项占用条</strong>（缓存 / 对话 / 工具 / 系统）。</p>
    </td>
  </tr>
  <tr>
    <td width="44%" valign="middle">
      <h3>📦 智能文件交付与远程自定义下载路径</h3>
      <p>文件卡片清晰区分<strong>下载到此设备</strong>（浏览器直下）与<strong>下载到指定设备…</strong>：弹窗选定在线机器后可实时浏览远程目录、自由修改路径、一键设为设备默认下载路径，并按需选择仅保存、打开文件夹或默认软件打开（原子 <code>O_EXCL | O_NOFOLLOW</code> 写入防覆盖）。</p>
    </td>
    <td width="56%" valign="middle">
      <img src="docs/images/features/smart-file-delivery.webp" alt="Yulor 智能文件交付演示：清晰区分下载到此设备与指定设备，支持远程目录浏览与自定义默认路径" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="56%" valign="middle">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="Yulor 用量仪表盘演示：2x2 齐整额度卡、滑动周期胶囊、多中心并发互通与一键默认成员审批" width="100%" />
    </td>
    <td width="44%" valign="middle">
      <h3>📊 2×2 额度卡、实时调度与通用 OIDC / 钉钉 SSO</h3>
      <p>多账号订阅池以均衡 <strong>2×2 网格与实时调度热力图</strong>清晰呈现；管理端内置纯开源<strong>通用 OIDC / OAuth2 单点登录</strong>（适配 Ory Hydra、Keycloak、Authentik、Okta 等，含 PKCE S256、JWKS 与统一登出）及可选<strong>钉钉 SSO</strong>，配备 11 语种待审批页与<strong>新成员一键审批</strong>。</p>
    </td>
  </tr>
  <tr>
    <td width="44%" valign="middle">
      <h3>🎯 隔离浏览器「元素吸管」Design Mode</h3>
      <p>在 Yulor 隔离浏览器中开启<strong>元素吸管</strong>，点击页面任意元素即可高亮框选并自动采集 CSS 选择器、React 组件名、尺寸与关键计算样式（自动脱敏密码与验证码输入框），<strong>一键插入输入框或直接发给 Agent 精修 UI</strong>。</p>
    </td>
    <td width="56%" valign="middle">
      <img src="docs/images/features/browser-design-mode.webp" alt="Yulor 隔离浏览器 Design Mode 元素吸管演示：点击页面元素拾取选择器与样式，一键发给 Agent 修改 UI" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="56%" valign="middle">
      <img src="docs/images/features/diff-line-review.webp" alt="Yulor 逐行 Diff 批注演示：点击代码变更行写下审查意见，一键回传 Agent 返工" width="100%" />
    </td>
    <td width="44%" valign="middle">
      <h3>💬 Diff 逐行批注 → 一键回传 Agent 返工</h3>
      <p>无论在 <strong>Git 变更全览面板</strong> 还是 <strong>对话流内联代码 Diff</strong> 中，点击任意代码行即可写下精准批注，汇总后一键<strong>插入输入框或直接发给当前 Agent</strong> 按 <code>path:line</code> 精准修改。</p>
    </td>
  </tr>
  <tr>
    <td width="44%" valign="middle">
      <h3>⚙️ <code>yulor.yaml</code> Worktree 零手动自动初始化</h3>
      <p>并行多 Agent 开发告别手工拷贝配置。创建隔离 Git Worktree 时自动读取仓库根 <strong><code>yulor.yaml</code></strong>，在严格路径围栏内安全复制本地 <code>.env</code>、软链缓存并自动执行 <code>scripts.setup</code> / <code>scripts.teardown</code>。</p>
    </td>
    <td width="56%" valign="middle">
      <img src="docs/images/features/yulor-yaml-worktree.webp" alt="Yulor yulor.yaml Git Worktree 自动初始化演示" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="56%" valign="middle">
      <img src="docs/images/features/custom-cli-engines.webp" alt="Yulor 内置三大引擎与可插拔自定义 CLI 引擎槽位演示" width="100%" />
    </td>
    <td width="44%" valign="middle">
      <h3>🧩 三大原生引擎 + 自定义 CLI 引擎插件</h3>
      <p>原生驾驭 macOS / Linux / Windows 上的 <strong>Claude Code</strong>、<strong>OpenAI Codex</strong> 与 <strong>Antigravity</strong>，并支持按宿主机一键启用 <strong>Qwen Code</strong>、<strong>Kimi CLI</strong>、<strong>OpenCode</strong>、<strong>Gemini CLI</strong>、<strong>Aider</strong> 或任意自定义终端 Agent（实时探测本机安装状态）。</p>
    </td>
  </tr>
</table>

<br />

## 🛠️ 核心亮点

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ 多机订阅纳管、统一成员侧栏与零凭证轻伴侣</h3>
      原生纳管 macOS / Linux / Windows 上的 <strong>Claude Code</strong>、<strong>Codex</strong> 与 <strong>Antigravity</strong>，以<strong>统一成员头像侧栏</strong>跨设备汇总会话（每行直显所属设备、默认不限并发），内置高速 5 小时/月历用量分析、<strong>宿主机网络穿透配置</strong>、<strong>多机免密 LAN SSH</strong> 及可选一键安装的<strong>零凭证客户机轻伴侣（Yulor Companion）</strong>。
    </td>
    <td width="50%" valign="top">
      <h3>📚 焕新 4 角色能力市场 &amp; 盲托管密钥</h3>
      一站治理 <strong>MCP、Skills、斜杠工作流与固定上下文</strong>——配备官方风格品牌 Squircle 图标、跨类别「已启用」图标墙、底划线标签与统一四栏状态条、去卡片化呼吸感列表、统一详情弹层、移动端底部毛玻璃悬浮搜索，以及管理员策略、盲托管密钥与实时 Token 估算。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 默认即中枢、一体化「工位呼吸卡」与按需选型</h3>
      任意会话默认即中枢，正文以<strong>一体化工位呼吸卡</strong>将节点任务单、过程、结构化回报与中枢验收全部收拢进卡内；支持空闲自动归档（验收后 15s / 回报后 60s / 空闲 3m，含活跃定时例程自动保活）与热唤醒复用、<strong>CLI / 模型 / 额度 / 并发感知按需选型</strong>、<code>yulor.yaml</code> Worktree、Webhook 与 <strong>24/7 例程</strong>。
    </td>
    <td width="50%" valign="top">
      <h3>🎨 精细 WebUI、Lucide 纯 SVG 图标与极速零闪烁首屏</h3>
      全站统一零字体依赖的 <strong>Lucide <code>1.75px</code> 纯 SVG 图标体系</strong>、<strong>微光泽 SVG 进度环内联任务卡</strong>与全端 60fps 丝滑折叠动效；结合按需分包、Brotli-11/`immutable` 长期缓存与零闪烁首屏（`CLS = 0`），外网与弱网同样顺滑，并支持 Design Mode、逐行 Diff 批注、<strong>11 种语言</strong>与 4 套主题。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 多终端无缝接续与原地跨机迁移</h3>
      电脑、平板与手机浏览器零安装随时切入同一会话，代码与进程始终留在执行机原地运行不断线；支持一键接管<strong>原生 PTY 终端</strong>（OAuth/2FA）与加密文件限时外链，并可将活跃会话与分支在名下机器间<strong>原地迁移</strong>。
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ 执行边界监控与 30 秒一键自托管</h3>
      实时监控权限级别、上下文占用、无进展看门狗、文件快照与按块回滚；本地 MCP 会话级随机 Bearer Token 鉴权、客户端 E2EE 与零入站端口；预构多架构 Docker + 可选 <strong>Caddy 自动 HTTPS</strong> + 单行 <code>yulor connect</code> 30 秒上线。
    </td>
  </tr>
</table>

<details>
<summary>展开完整能力矩阵明细表（6 大能力域 · 21 项完整开源能力）</summary>

<br />

| 能力域 | 核心功能 | 关键细节与机制 | 覆盖范围 |
|---|---|---|---|
| **多机与团队管理** | **三引擎 + 自定义 CLI 执行机统一纳管** | 原生接入 Claude Code、OpenAI Codex、Google Antigravity，自动发现各机可用模型与单机多订阅槽位，并支持按宿主机插拔 Qwen Code、Kimi CLI、OpenCode、Gemini CLI、Aider 等自定义终端 Agent | `macOS · Linux · Win` |
| **多机与团队管理** | **多账号与共享宿主机硬隔离（零坐席限制）** | 邀请制多账号工作空间、共享宿主机成员目录硬隔离、管理员与成员完全对齐的「成员 + 头像」统一侧栏，默认不限并发（`0/0/0`）并支持按需开启共享限流 | `零授权墙 · MIT` |
| **多机与团队管理** | **宿主机穿透、免密 LAN SSH 与 Companion v1.6.0** | 内置 `FRP` / `Tailscale` / `Cloudflare Tunnel` 一键出口穿透、多机免密局域网 SSH 向导（`manage_lan_ssh`）、单守护进程 SHA-256 多成员隔离的 Yulor Companion v1.6.0（15 分钟保活隧道复用池、轻量 OS 自拉起、`127.0.0.1` 端口白名单 HTTP 代理、默认常用工作区记忆、热加入与引用计数卸载），以及可选自托管内网本地加速服务（`deploy/lmc/fetch-lan-assets.sh`，未配置自动回退在线） | `macOS · Linux · Win` |
| **多机与团队管理** | **实时调度热力图、配额分析与凭据防互踢** | 聚合 5 小时官方窗口、月历热图、「设备状态」各机实时会话明细与 24h/多日负载热力图、缓存防闪动成员统计，以及 Windows/Linux 同机 Claude 凭据血缘双向同步 | `多机聚合 · 本地账本` |
| **能力市场与治理** | **4 角色能力市场、MCP 在线探活与长会话热刷新** | 统一管理 MCP（HTTP/SSE 与 Stdio）、Skills、斜杠工作流与固定上下文；支持防 DNS 重绑定与 SSRF 的一键在线探活（`检测连接` / `manage_extensions(probe)`）、5 分钟节流三引擎长会话目录热刷新、服务端重启保活、盲托管加密密钥、受众绑定 HMAC 身份签章透传（`${yulor:identityToken}`）与 Token 估算 | `全引擎注入` |
| **能力市场与治理** | **宿主机与个人电脑工作区 Skills 自动发现 + `/` 补全** | 自动扫描宿主机与已绑个人电脑项目目录（`.claude`/`.agents`/`.codex`/`.cursor`）直通 `/` 模糊补全并聚合能力市场技能，内置语境自适应提示词助手 | `全端 Web` |
| **跨 CLI 与节点协作** | **默认即中枢与一体化「工位呼吸卡」** | 任意会话默认即中枢，工位呼吸卡将任务单、过程、节点结构化回报、往来消息与中枢验收结论全部收拢卡内不拆断轮次；验收后 15s / 回报后 60s / 空闲 3m 自动归档释放内存，托管活跃定时任务自动保活并支持热唤醒复用 | `跨机 · 多任务并行` |
| **跨 CLI 与节点协作** | **CLI / 模型 / 额度 / 并发感知按需选型** | 中枢实时掌握全机 CLI 状态、模型/思考目录、跨机合并额度与账号/宿主机并发余量——自己做更省更快时直做，仅在需要干净上下文、独立模型专长、省额度或并行/Worktree 时精准调度执行节点 | `Claude · Codex · Agy` |
| **跨 CLI 与节点协作** | **`yulor.yaml` Worktree 零手动初始化** | 创建或清理隔离 Git Worktree 时自动按仓库根 `yulor.yaml` 安全复制本地文件（如 `.env`）、软链缓存并执行 `scripts.setup` / `scripts.teardown` | `分支隔离 · 零手动` |
| **跨 CLI 与节点协作** | **跨会话邮件、Webhook 触发器与 24/7 例程** | 持久化跨会话/跨机内部邮件与自动唤醒、带 HMAC 验签的钉钉/云效/GitHub 外部事件触发器（`/v1/lmc/hooks/:id`）以及关掉浏览器照跑的 24/7 守护进程定时例程（CAS 防重跑） | `无人值守 · 24/7` |
| **多端接续与终端** | **多端无缝接续、零位移交互与手机端统一菜单** | 按需分包、Brotli-11/Zstd-19 预压缩 + 1 年 `immutable` 缓存、零闪烁首屏（`CLS = 0`）、侧栏四档会话排序、0px 零位移发送/排队反馈、手机右上角单一 `⋯` 菜单与跨端同步关闭的交互面板弹窗 | `桌面 / 移动 Web` |
| **多端接续与终端** | **原地跨机迁移与集群出口自愈排空** | 支持机主自有设备 5 级工作区同步迁移与成员右键共享/集群会话跨设备迁移（一键选最优健康节点或指定已授权同侪），并内置出口持续异常自动排空与 90 秒僵死回合保护 | `跨机器 · 跨 OS` |
| **多端接续与终端** | **隔离浏览器 Design Mode 与 QA 诊断** | 低延迟 WebP 分屏接管隔离浏览器，支持点击页面元素拾取选择器/组件/样式直传 Agent（自动脱敏密码与验证码），内置 `browser_inspect_diagnostics` 一键采集控制台与接口报错 | `桌面 / 移动 Web` |
| **多端接续与终端** | **原生 PTY 交互终端** | Web 端一键接管原生交互终端完成 OAuth、二次验证、SSH 或人工干预，完成后丝滑交还 Agent 继续执行 | `自有设备 · Web` |
| **易用 WebUI 与审阅** | **Lucide 纯 SVG 图标、微光泽任务卡与 60fps 动效** | 全站统一零依赖 Lucide `1.75px` 圆润描边纯 SVG 图标（`YulorIcon`）、微光泽立体内联任务进度卡（实时 SVG 进度环 + 纵向时间轴 + 进行中呼吸聚焦）与全端 60fps 丝滑展开/收起过渡 | `全端 Web` |
| **易用 WebUI 与审阅** | **对话内联 &amp; 全量 Git Diff 逐行批注直发** | 在对话流内联代码 Diff 与 PR 风格变更全览面板中点击任意代码行写批注，汇总后一键直发 Agent 按 `path:line` 精准返工 | `全端 Web` |
| **易用 WebUI 与审阅** | **方案逐段批注、安全交互 HTML 与审查队列** | 带版本号的结构化方案行内逐段批注、默认零同源安全交互式 HTML 文件预览（支持交互/静态一键切换）、双向 HTML 交互画布（`window.lmc.submit`）以及跨会话统一的审查队列收件箱 | `全端 Web` |
| **易用 WebUI 与审阅** | **双会话分屏与节点分叉** | `Alt + 点击` 任意双会话并排对照或并行处理；从任意历史节点分叉（Fork）新会话，支持划选引用与侧边追问 | `桌面 Web` |
| **易用 WebUI 与审阅** | **富文本复制、分享图与复盘** | 一键复制带排版富文本（直贴飞书 / Notion / Word）、高清长图分享卡、`Cmd/Ctrl+F` 会话检索及工作复盘（Reflect） | `全端 Web` |
| **易用 WebUI 与审阅** | **加密文件交付与限时外链** | Agent 通过 `publish_file` / `share_file` 交付持久化加密产物，支持站内浮窗直览与按需生成带有效期的匿名下载外链 | `E2EE · 全端 Web` |
| **执行边界与安全** | **检查点回滚、看门狗与 E2EE 自托管** | 按会话细控权限档位、无进展看门狗、文件快照与按块回滚、本机 MCP 会话级随机 Bearer Token 鉴权、客户端 E2EE、零入站端口与 30 秒 Docker 部署 | `100% 自托管` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ 选型对比

| | 终端直跑 CLI | 桌面 AI IDE | 云端 SaaS | **Yulor（MIT · 完整自托管）** |
|---|---|---|---|---|
| **订阅与多机管理** | 散落各机手动管 | 绑定单机 | 云端算力 + 抽成 | **多机与共享宿主机统一纳管（零抽成、零坐席限制）** |
| **能力与上下文** | 本机各自折腾 | 单机工作区 | 厂商云托管 | **团队/个人能力市场（MCP / Skills / 工作流 / 上下文）** |
| **跨 CLI 与协作** | 单会话孤岛 | 单人单引擎 | 单一厂商 | **三引擎互通 · 主控/节点分工 · 会话间通信** |
| **WebUI 与多端接续** | 仅 SSH / tmux | 绑定桌面 | 网页优先 | **易用全功能 Web · 隔离浏览器 · 多端无缝接续** |
| **执行边界与安全** | 无统一围栏 | 本地人工盯屏 | 源码出境上云 | **检查点回滚 · 看门狗 · E2EE 源码留本地** |
| **无人值守自动化** | 关终端即断 | 需保持前台 | 额外计费 | **24/7 守护进程例程 · CAS 防重跑 · 审查队列** |

> [!NOTE]
> 代码仓库、运行环境与 CLI 订阅均保留在执行机本地。切换浏览器不会搬移本地文件或进程；跨引擎交接传递的是显式结构化任务上下文。

---

<a id="quick-start"></a>
## 🚀 快速开始

仅需服务端 **Docker**、执行机 **Node.js 20+** 与任意现代浏览器。

### 1. 启动中心（傻瓜式交互向导 / 一键命令）

```sh
# 推荐：交互式双语引导部署向导（macOS / Linux / 群晖 NAS）
# 自动完成环境/端口/内存预检，支持本机 / 局域网 / 自动 Caddy HTTPS / 反代穿透、内置或外部 MySQL
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh
```

```powershell
# Windows 服务器 / PC（PowerShell 交互式双语向导）
irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.ps1 | iex
```

```sh
# 或使用静默一行命令：
# 本地 30 秒试玩（http://localhost:4193）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# 公网域名自动 HTTPS（内置 Caddy + Let's Encrypt）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> 想先可视化勾选再动手？直接用浏览器打开零依赖的**可视化部署配置生成器**（[`docs/setup-wizard.html`](docs/setup-wizard.html)），点选网络与数据库即可复制命令或一键下载全套 `docker-compose.yml` + `.env` + 反代/隧道配置。启动后打开输出链接（`/?setup=...&lang=zh-Hans`）即可首屏选语言、创建主账号，并进入 **Web 0→1 实时接入引导工作台**。

<details>
<summary>其他方式：独立 Compose 文件或源码构建</summary>

复制 [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) 与 [`.env.example`](deploy/docker/.env.example)，或从源码构建：

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

详见[部署指南](deploy/lmc/README.zh-CN.md)。

</details>

### 2. 接入执行机（自动配 PATH、AI CLI 就绪体检与免 sudo 开机自启）

```sh
# macOS / Linux（Node.js 20+）—— 一键安装、配对、启后台守护并做 CLI 体检
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com

# 或启动全交互式 Agent 引导（中心连通检测 + 配对 + CLI 体检 + 一键开机自启）：
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --setup
```

```powershell
# Windows（PowerShell）
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
# 或交互式引导：$env:YULOR_SETUP="1"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

本地试玩时将 `https://yulor.example.com` 替换为 `http://localhost:4193`；随时运行 `yulor daemon install` 即可配置免 `sudo` 开机自启。

> [!IMPORTANT]
> 请先在执行机安装并登录所需 CLI 引擎——**Yulor 不替代模型厂商账号或订阅。**

### 3. 开始使用

打开浏览器即可发起会话，或从终端启动：

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor setup           # 交互式执行机引导接入 + 开机自启
yulor daemon install  # 配置免 sudo 跨平台开机自启服务
yulor doctor          # 检查 Agent、引擎与连接状态
yulor connect <url>   # 重连或切换中心
```

<sub>提示：<code>npm i -g happy</code> 安装的是上游产品，而非 Yulor。</sub>

<details>
<summary>升级与可选 <code>.env</code> 配置</summary>

Docker 部署运行 `docker compose pull && docker compose up -d`，源码部署重跑 `deploy/lmc/up.sh https://lmc.example.com`。

| `.env` 变量 | 用途 |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | 浏览器访问的规范 HTTPS 地址（含非标准端口）。 |
| `LMC_FILE_SHARE_ORIGIN` | 可选的独立外部下载链接域名。 |
| `LMC_LAN_ASSET_ORIGIN` | 可选的局域网加速包下载地址覆盖（搭配 `deploy/lmc/fetch-lan-assets.sh` 托管 OpenSSH/Node.js）。 |
| `LMC_OIDC_*` | 可选的通用 OIDC / OAuth2 单点登录预设（如 `LMC_OIDC_ENABLED`、`LMC_OIDC_ISSUER`、`LMC_OIDC_CLIENT_ID`、`LMC_OIDC_CLIENT_SECRET`，亦可在后台管理面板实时配置）。 |
| `LMC_TRUSTED_PROXIES` | 允许传递转发头的反向代理 IP 或网段。 |

请定期备份数据库、文件存储与 `LMC_MASTER_KEY`（并与数据库备份分开保管）。

</details>

---

<a id="how-it-works"></a>
## 🏗️ 架构原理

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="概念示意图：多端浏览器经由自托管 Yulor 中心连接多台执行机" width="100%" />
  </picture>
  <p><sub>概念示意图（浅色与深色双版），下方矢量图为实际系统拓扑。</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-architecture-dark-zh-Hans.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-architecture-light-zh-Hans.svg" />
    <img src="docs/images/i18n/yulor-architecture-light-zh-Hans.svg" alt="Yulor 系统架构图：浏览器工作台通过 HTTPS 与 WebSocket 连接自托管中心，中心通过出站反向 RPC 调度执行机 Agent" width="100%" />
  </picture>
</div>

- **执行机零入站端口**：设备 Agent 主动出站建立反向 RPC，仅需中心可访问。
- **职责清晰分层**：会话记录与加密文件留在中心（源机离线仍可查看下载），项目源码始终留在本机。

<details>
<summary>文本 Mermaid 图与交互式架构图解</summary>

```mermaid
flowchart TB
    users["用户 · 独立账号"] <--> browser["浏览器工作台 · 桌面 / 平板 / 手机"]
    browser <-->|HTTPS + WebSocket| centre["自托管 Yulor 中心"]
    centre <--> storage[("会话 / 任务记录与加密文件存储")]
    agent["执行机 · Yulor 设备 Agent"] <-->|出站连接 + 反向 RPC| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["项目文件 · 工具 · 模型服务"]
    cli -. "按需配置的工具" .-> memory[("外部记忆服务")]
```

可本地打开的交互图解：[整体架构](docs/diagrams/architecture.html)、[会话启动](docs/diagrams/spawn-session.html)、[加密流程](docs/diagrams/encryption.html)，以及[中心架构](docs/backend-architecture.md)与[CLI 架构](docs/cli-architecture.md)。

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ 安全与隐私

- **多账号隔离治理、通用 OIDC 单点登录、MCP 身份签章与本地鉴权**：支持邀请制多账号与共享宿主机目录围栏隔离、零依赖 `node:crypto` 通用 OIDC/OAuth2 单点登录（非对称 JWKS、PKCE S256 与统一登出）与可选钉钉 SSO、管理员盲托管加密密钥、防 DNS 重绑定与分级内网防护的 MCP 在线探活、仅管理员可控的受众绑定 HMAC 身份签章透传（`${yulor:identityToken}`）、可选宿主机网络穿透、本机 MCP 会话级 32 字节随机 Bearer Token 鉴权、协管员分权配置且严隔私密会话、局域网免密 SSH 防反代/回环保护，以及零凭证多成员 SHA-256 隔离的 Yulor Companion v1.6.0（支持 `127.0.0.1` 端口白名单 HTTP 代理）。
- **客户端 E2EE**：会话内容与文件分片在客户端加密后上传，账号根密钥由 `LMC_MASTER_KEY` 保护（**中心运维者位于信任边界内**），详见[加密说明](docs/encryption.md)。
- **100% 自托管控制面**：不依赖 Happy 中继、强制 App 或上游语音/推送/遥测；Yulor 权限不替代操作系统沙箱。

<details>
<summary>兼容性与边界说明</summary>

- **浏览器优先**：Web 工作台是主客户端；原生 iOS / Android / Tauri 分发需替换为自有签名。
- **执行机需在线**：关闭浏览器不影响 Agent 运行，主机休眠或关机时任务暂停。
- **隔离外部服务**：共用数据库或记忆端点需在对应外部系统内独立控权。
- **历史兼容**：部分内部字段保留 `happy` 命名；旧命令 `yulor gemini` 已弃用，请改用 `yulor agy`。

</details>

<a id="documentation"></a>
## 📚 文档索引

| 主题 | 文档 |
|---|---|
| **安装、部署与升级** | [简体中文](deploy/lmc/README.zh-CN.md) · [English](deploy/lmc/README.md) |
| **协议与会话事件** | [线协议](docs/protocol.md) · [会话协议](docs/session-protocol.md) |
| **加密与密钥管理** | [加密说明](docs/encryption.md) |
| **架构与扩展** | [后端架构](docs/backend-architecture.md) · [CLI 架构](docs/cli-architecture.md) · [多进程模式](docs/multi-process.md) |
| **模型、邮件与配额** | [模型发现](docs/model-discovery.md) · [可靠邮件](docs/reliable-agent-mail.md) · [无进展诊断](docs/engine-no-progress.md) · [配额采集](docs/account-quota.md) |
| **参与贡献** | [贡献指南](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>仓库目录结构</summary>

| 路径 | 职责 |
|---|---|
| `packages/lmc-app` | Expo / React Native Web 工作台与客户端加密。 |
| `packages/lmc-server` | Fastify + Socket.IO 中心服务、Prisma/MySQL、权限与文件 API。 |
| `packages/lmc-cli` | 设备守护进程、引擎封装、文件交付、编排与邮件工具。 |
| `packages/lmc-wire` | 共用协议 Schema 与契约定义。 |
| `deploy/docker` &amp; `deploy/lmc` | 独立 Docker Compose（含可选 Caddy HTTPS）与源码部署脚本。 |
| `packages/codium` | 实验性桌面集成。 |

</details>

---

<div align="center">
  <p>
    <strong>如果 Yulor 帮你顺畅统管了多机或团队的 AI 编码工作流，欢迎点一颗 ⭐ Star 支持！</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="GitHub Star 数" /></a>
  </p>
  <p>
    Yulor 于 2026 年 9 月自 <a href="https://github.com/slopus/happy">Happy</a> 分支演进而来，作为独立的多引擎自托管协作工作台持续迭代。<br />
    基于 <a href="LICENSE">MIT 许可证</a> 开源。
  </p>
</div>
