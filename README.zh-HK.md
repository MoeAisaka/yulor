<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/i18n/yulor-hero-dark-zh-Hant.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/i18n/yulor-hero-light-zh-Hant.svg" />
  <img src="brand/i18n/yulor-hero-light-zh-Hant.svg" alt="Yulor · 悠絡 — 面向 Claude Code、OpenAI Codex 與 Antigravity 的自託管工作台" width="100%" />
</picture>

<h3>一個自託管控制台，統管所有機器上的 Claude Code、Codex 與 Antigravity。</h3>

<p><strong>零訂閱抽成</strong> · <strong>程式碼 100% 留本地 + E2EE</strong> · <strong>跨 CLI 總控/節點編排</strong> · <strong>30 秒 Docker 一鍵部署</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="GitHub Star 數" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="最新版本" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="GHCR Docker 映像檔" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="CI 狀態" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="MIT 授權條款" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/介面語言-11_種語言-4f46e5?style=flat-square" alt="11 種介面語言" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 30 秒速啟</strong></a> ·
  <a href="#who-is-it-for">👥 適用對象</a> ·
  <a href="#highlights">✨ 核心亮點</a> ·
  <a href="#comparison">⚖️ 選型對比</a> ·
  <a href="#how-it-works">🏗️ 架構原理</a> ·
  <a href="#sharing-and-privacy">🛡️ 保安與私隱</a> ·
  <a href="#documentation">📚 文檔</a>
</p>

<p id="languages">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文（台灣）</a> ·
  <strong>繁體中文（香港）</strong> ·
  <a href="README.zh-MO.md">繁體中文（澳門）</a> ·
  <a href="README.zh-SG.md">简体中文（新加坡）</a><br />
  <a href="README.ja.md">日本語</a> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ru.md">Русский</a>
</p>

<p>
  <sub>原名 <strong>LMC / Link my Cli</strong>（<code>lmc-workspace</code>）—— 同一項目與完整歷史，既有指令與設定維持兼容（<a href="docs/branding.md">更名說明</a>）。</sub>
</p>

</div>

---

源碼、倉庫與既有的 **Claude Code、OpenAI Codex、Antigravity** 訂閱始終留在你自己的主機上；你可於任意瀏覽器或手機接續工作階段、編排多 Agent 團隊，並運行 24/7 定時巡檢。

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-ui-showcase-dark-zh-Hant.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-ui-showcase-light-zh-Hant.png" />
    <img src="docs/images/i18n/yulor-ui-showcase-light-zh-Hant.png" alt="Yulor 真實 Web 工作台介面截圖：側欄顯示三台在線裝置與 Claude Code / Codex / Antigravity 會話，主視圖呈現折疊工具執行摘要、語法高亮程式碼回覆與統一模型/思考/權限輸入框" width="100%" />
  </picture>
  <p><sub>Yulor 真實 Web 介面實拍（淺色與深色雙主題）—— 多機在線側欄、三引擎會話、折疊執行步驟與統一模型/思考/權限輸入框（脫敏示範數據）。</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-bento-dark-zh-Hant.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-bento-light-zh-Hant.png" />
    <img src="docs/images/i18n/yulor-bento-light-zh-Hant.png" alt="Yulor 三大核心支柱全景：訂閱/規則與團隊隔離治理、跨 CLI 多 Agent 協作與 24/7 例程、多端接續與執行邊界監控" width="100%" />
  </picture>
</div>

---

<a id="who-is-it-for"></a>
## 👥 適合誰使用

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h3>🖥️ 多機多引擎開發者</h3>
      <p><em>一個工作台管理所有主力機</em></p>
      <ul>
        <li>統一駕馭 Mac / Linux / Windows 三引擎</li>
        <li>總控派發並行 Worker 與 Worktree 隔離</li>
        <li>各裝置獨立配額檢視，原地跨機遷移工作階段</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 遠端與流動操控者</h3>
      <p><em>離開座位亦可順手推進</em></p>
      <ul>
        <li>手機、平板及瀏覽器免安裝無縫接續</li>
        <li>看 Diff、行內批註方案、點選預覽改 UI</li>
        <li>一鍵接管共享 PTY 終端機，24/7 定時值守</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>🛠️ 多機極客與團隊共享協作</h3>
      <p><em>個人多機與團隊共享主機全能開源</em></p>
      <ul>
        <li>多帳戶邀請與共享主機硬隔離，零授權牆、零人數上限</li>
        <li>4 角色能力市場：MCP、Skills、工作流、固定上下文與盲託管密鑰</li>
        <li>宿主機網絡穿透（FRP/Tailscale/Cloudflare）、Webhook 觸發器、免密 LAN SSH 與零憑證輕伴侶</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **完整開源版（MIT · 無授權牆）**：本倉庫以 MIT 授權提供 **Yulor 完整功能**，無授權牆、無坐席上限（預設不限併發 `0/0/0`）——涵蓋跨機器三 CLI 總控（預設總控模式、回報與驗收全收攏的工位呼吸卡、CLI/額度/併發感知按需調度與自動歸檔/排程保活）、統一成員頭像側欄與手機工作台工具箱、多成員帳戶（管理員 / 協管員 / 成員）與共享主機隔離、全新品牌 Squircle 四角色能力市場（含統一四欄狀態條與盲託管密鑰）、全站 Lucide `1.75px` 純 SVG 圖示、微光澤 SVG 進度環任務卡、Brotli/`immutable` 零閃爍極速首屏、宿主機網絡穿透、Webhook 觸發器、隔離瀏覽器設計模式、行內 Diff 審閱、自訂 CLI 引擎、區域網免密 SSH 及可選一鍵安裝零憑證輕伴侶（Yulor Companion）。

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **`v2.10.29` 里程碑新特性（`Agent 1.2.279`）**：**純開源通用 OIDC / OAuth2 單點登入與統一登出**（零依賴 `node:crypto` 非對稱 JWKS 驗簽、PKCE S256、`end_session_endpoint` 統一登出回跳、`LMC_OIDC_*` 預設與管理端熱設定，與密碼及釘釘登入無縫共存）、**動態算力集群故障自癒與成員右鍵跨機遷移**（集群出口持續異常自動排空與 90 秒僵死回合保護、殭屍並發紀錄惰性回收、宿主持續網絡親和標籤，及成員自有共享/集群會話右鍵「遷移到其他裝置」）、**Yulor Companion v1.6.0 與內網本地加速**（15 分鐘保活隧道複用池、輕量 OS 自動拉起、`127.0.0.1` 本機連接埠白名單 HTTP 代理、預設常用工作區記憶、多成員 SHA-256 隔離與可選 `$DATA_DIR/assets/` 內網加速）、**能力市場 MCP 線上探活、三引擎長會話熱刷新與最新 CLI 適配**（固定解析 IP 防 DNS 重綁定/SSRF 探活、服務端重啟 MCP 保活、5 分鐘節流目錄熱刷新、Antigravity 1.5.31 ACP `/usage` 與上下文直通、Codex 動態 `isDefault` 預設模型、Claude 2.1.347+ 背景任務邊界加固及同賬號跨機紀錄直讀），以及**安全互動式 HTML 預覽與介面精修**（預設零同源互動沙盒並可切靜態、11 語種待審批頁重構、側欄額度零滯後展開與同色系傳送打剔銜接）。

### ✨ 核心體驗動圖速覽

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="⚡ 動態算力集群與優雅排空" width="100%" /><br />
      <sub><strong>⚡ 動態算力集群與優雅排空</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/workbench-stage-review.webp" alt="🧭 右側工作台、批註與上下文" width="100%" /><br />
      <sub><strong>🧭 右側工作台、批註與上下文</strong></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/smart-file-delivery.webp" alt="📦 智能檔案交付與遠端目錄儲存" width="100%" /><br />
      <sub><strong>📦 智能檔案交付與遠端目錄儲存</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="📊 2×2 額度卡、動效與企業 SSO" width="100%" /><br />
      <sub><strong>📊 2×2 額度卡、動效與企業 SSO</strong></sub>
    </td>
  </tr>
</table>
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ 核心亮點

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ AI 訂閱、執行機與用戶統一管理</h3>
      原生納管 <strong>Claude Code</strong>、<strong>Codex</strong> 與 <strong>Antigravity</strong>（macOS / Linux / Windows），按機器配置多訂閱槽位並根據真實帳本統計 5 小時/月曆配額；多帳號預設私密，支援細粒度權限、邀請範本與管理員按帳號檢視。
    </td>
    <td width="50%" valign="top">
      <h3>📚 全域規則、Skills、脈絡與知識庫治理</h3>
      於執行機端集中維護團隊全域規則、Skills、結構化脈絡與外部記憶/知識庫（MCP），免去各成員重複設定；共享裝置透過<strong>主機端記憶體策略代理硬隔離</strong>各帳號 MCP 與記憶空間，屏蔽主機 <code>.mcp.json</code> 與全域技能。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 跨 CLI 互通、總控/節點分工與會話協作</h3>
      打通三大 CLI 引擎實現明確結構化脈絡接力；總控工作階段可跨機派發並行執行節點（自動啟用<strong>原生 Git Worktree 隔離</strong>），配合持久化內部郵件與關聯紀錄查閱自主協同，並支援 <strong>24/7 常駐排程例程</strong>。
    </td>
    <td width="50%" valign="top">
      <h3>🎨 開箱易用 WebUI 與深度審閱工作台</h3>
      告別 SSH/tmux，瀏覽器即享實時應用預覽（<strong>點擊元素發送 UI 視覺批註</strong>）、結構化方案逐段批註、雙向互動畫布、<strong>雙工作階段分屏</strong>、訊息分岔、富文字複製與分享圖、<strong>11 種語言</strong>與 4 套主題，以及 4K@120Hz 背景自動靜默節能。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 多終端無縫接續與原地跨機遷移</h3>
      電腦、平板與手機瀏覽器零安裝隨時切入同一工作階段，程式碼與進程始終留在執行機原地運行不斷線；支援一鍵接管<strong>共享 PTY 終端機</strong>（OAuth/2FA）與加密檔案限時外鏈，並可將進行中的工作階段與分支<strong>原地跨機遷移</strong>。
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ 工作階段執行邊界監控與 30 秒一鍵部署</h3>
      實時監控權限級別、上下文佔用、無進展看門狗、檔案快照與按區塊還原；共享裝置自動鎖定高危還原與原生終端機，疊加客戶端 E2EE 與零入站埠；預構多架構 Docker + 可選 <strong>Caddy 自動 HTTPS</strong> + 單行 <code>yulor connect</code> 30 秒上線。
    </td>
  </tr>
</table>

<details>
<summary>展開完整能力矩陣明細表（7 大能力域 · 20 項明細）</summary>

<br />

| 能力域 | 核心功能 | 關鍵細節與機制 | 覆蓋範圍 |
|---|---|---|---|
| **資源與帳號治理** | **AI 訂閱與執行機統一納管** | 原生接入 Claude Code、OpenAI Codex、Google Antigravity，自動偵測各機可用模型、支援單機多訂閱槽位與多部執行伺服器集中管理 | `macOS · Linux · Win` |
| **資源與帳號治理** | **多帳號與細粒度權限** | 帳號資料預設私密，按 `read` / `send` / `stop` / `approve` / `configure` 明確授權，設邀請預設授權範本、管理員按帳號分組與 PIN 鎖 | `多用戶中心` |
| **資源與帳號治理** | **真實配額與用量分析** | 基於 CLI 本地真實帳本聚合 5 小時官方視窗、月曆熱圖、按模型/機器 Token 統計與快取命中率（不做虛構費用估算） | `多機聚合 · 按帳號` |
| **規則與知識治理** | **全域規則、Skills 與知識庫管理** | 於執行機端集中維護團隊全域規則（`AGENTS.md`）、Skills、結構化脈絡與外部記憶/知識庫 MCP，團隊成員開箱複用無須本機折騰 | `團隊集中 · 跨機同步` |
| **規則與知識治理** | **主機端 MCP 與記憶硬隔離** | 共享執行機經主機端記憶體策略代理按帳號隔離 MCP 與外部記憶（fail-closed，屏蔽主機 `.mcp.json` 與全域技能），嚴防憑證與知識串線 | `共享裝置強制` |
| **跨 CLI 與節點協作** | **跨 CLI 脈絡互通接力** | 打破單一廠商限制，同一任務鏈可在 Claude Code、Codex、Antigravity 間流轉（如擬方案 → 寫碼 → 複審），傳遞明確結構化交接脈絡 | `Claude · Codex · Agy` |
| **跨 CLI 與節點協作** | **總控 / 執行節點分工（Hub / Worker）** | 總控工作階段透過 `spawn_worker` / `assign_task` / `await_report` / `review_report` 跨機派工，執行節點於隔離 Git worktree 並行開發並集中驗收 | `跨機 · 並行多工` |
| **跨 CLI 與節點協作** | **工作階段間可靠通訊與紀錄查閱** | 持久化跨工作階段/跨機內部郵件投遞與自動喚醒，支援唯讀拉取關聯工作階段紀錄（`list_sessions` / `send_to_session` / `read_session_transcript`） | `全引擎 · 持久化` |
| **跨 CLI 與節點協作** | **24/7 常駐排程例程（Routines）** | Cron 定時與事件例程於執行機常駐進程持續運行（關閉瀏覽器照跑），CAS 原子防重跑，結果自動進入審查佇列並推送通知 | `無人值守 · 24/7` |
| **多端接續與終端機** | **多終端零安裝無縫接續** | 桌面、平板與手機瀏覽器隨時開啟同一工作階段，程式碼與進程始終留在執行機持續運行，切換裝置不丟狀態、不搬移檔案 | `桌面 / 流動 Web` |
| **多端接續與終端機** | **原地跨機遷移** | 將進行中的工作階段與分支原地遷至另一部在線執行機無縫接續，內置 5 級自動工作區同步（乾淨推送 / 本地提交 / 修補中繼） | `跨機器 · 跨 OS` |
| **多端接續與終端機** | **實時應用預覽與視覺批註** | 分屏直連執行機本地開發伺服器，支援 E2EE 遙距畫面快照與點擊介面元素回傳精準 UI 修改意見給 Agent | `桌面 / 流動 Web` |
| **多端接續與終端機** | **共享 PTY 互動終端機** | 網頁端一鍵接管原生互動終端機完成 OAuth、雙重認證、SSH 或人手操作，完成後順暢交還 Agent 繼續執行 | `自有裝置 · Web` |
| **易用 WebUI 與審閱** | **方案批註、畫布與審查佇列** | 具版本號的結構化方案行內逐段批註、雙向 HTML 互動畫布（`window.lmc.submit`）以及跨工作階段統一的審查佇列收件箱 | `全端 Web` |
| **易用 WebUI 與審閱** | **雙工作階段分屏與節點分岔** | `Alt + 點擊` 任意雙工作階段並排對照或並行處理；從任意歷史節點分岔（Fork）新工作階段，支援劃選引用與側邊追問 | `桌面 Web` |
| **易用 WebUI 與審閱** | **富文字複製、分享圖與覆盤** | 一鍵複製保留排版的富文字（直貼 Notion / Word / 飛書）、高清長圖分享卡、`Cmd/Ctrl+F` 搜尋及工作覆盤（Reflect） | `全端 Web` |
| **易用 WebUI 與審閱** | **加密檔案交付與限時外鏈** | Agent 透過 `publish_file` / `share_file` 交付持久化加密產出，支援站內浮窗直覽與按需建立限時匿名下載外鏈 | `E2EE · 全端 Web` |
| **執行邊界與保安** | **工作階段執行邊界監控與看門狗** | 按工作階段細控權限級別與高危操作審批，實時觀測上下文佔用/耗時與無進展看門狗（no-progress detection），共享裝置自動鎖定破壞性還原與原生終端機 | `全引擎 · 實時監控` |
| **執行邊界與保安** | **檔案快照與按區塊還原** | 每次檔案改動自動建立檢查點（Checkpoint），支援 Diff 審閱與按改動區塊（per-hunk）精準撤銷或整輪安全還原 | `全引擎 · Git 倉庫` |
| **執行邊界與保安** | **E2EE、一鍵部署與高刷節能** | 客戶端加密 + 零入站反向 RPC；預構 GHCR Docker + 可選 Caddy 自動 HTTPS + 單行 `yulor connect`；11 種語言、4 套主題與 4K@120Hz 背景自動靜默 | `100% 自託管` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ 選型對比

| | 終端直跑 CLI | 桌面 AI IDE | 雲端 SaaS | **Yulor（自託管）** |
|---|---|---|---|---|
| **訂閱與算力治理** | 散落各機手動管 | 綁定單機席位 | 雲端算力 + 抽成 | **AI 訂閱、執行機與成員統一納管（零抽成）** |
| **規則與知識庫** | 本機各自維護 | 單機工作區 | 廠商雲端託管 | **全域規則/Skills/知識庫集中維護 · 帳號硬隔離** |
| **跨 CLI 與協作** | 單工作階段孤島 | 單人單引擎 | 單一廠商 | **三引擎互通 · 總控/節點分工 · 工作階段通訊** |
| **WebUI 與多端接續** | 僅 SSH / tmux | 綁定桌面 | 網頁優先 | **易用全功能 Web · 多端無縫接續 · 原地遷移** |
| **執行邊界與保安** | 無統一圍欄 | 本地人手盯屏 | 源碼上雲 | **邊界監控/審批 · 共享安全鎖 · E2EE 留本地** |
| **無人值守自動化** | 關終端即斷 | 需保持前景 | 額外計費 | **24/7 常駐例程 · CAS 防重跑 · 審查佇列** |

> [!NOTE]
> 代碼倉庫、運行環境及 CLI 訂閱均保留於執行主機本機。切換瀏覽器不會搬移本機檔案或進程；跨引擎交接傳遞的是明確結構化任務脈絡。

---

<a id="quick-start"></a>
## 🚀 快速開始

只需伺服器 **Docker**、執行主機 **Node.js 20+** 及任意現代瀏覽器。

### 1. 啟動中心

```sh
# 推薦：互動式傻瓜引導部署精靈（環境/網絡/數據庫全引導，亦可使用 docs/setup-wizard.html）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh

# 本機 30 秒試玩（http://localhost:4193）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# 公網網域自動 HTTPS（內置 Caddy + Let's Encrypt）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> 自動拉取 `ghcr.io/moeaisaka/yulor:latest`、啟動 MySQL 8.4 並執行資料庫遷移。開啟輸出網址即可於瀏覽器建立首個管理員帳戶（公網 HTTPS 需填入腳本輸出或 `docker compose logs yulor` 的一次性權杖）。

<details>
<summary>其他方式：獨立 Compose 檔案或原始碼建置</summary>

複製 [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) 與 [`.env.example`](deploy/docker/.env.example)，或從原始碼建置：

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

詳見[部署指南](deploy/lmc/README.zh-CN.md)。

</details>

### 2. 接入執行主機

```sh
# macOS / Linux（Node.js 20+）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com
```

```powershell
# Windows（PowerShell）
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

本機試玩時將 `https://yulor.example.com` 改為 `http://localhost:4193`。

> [!IMPORTANT]
> 請先於執行主機安裝並登入所需 CLI 引擎——**Yulor 不會取代模型供應商帳戶或訂閱。**

### 3. 開始使用

打開瀏覽器即可發起工作階段，或由終端機啟動：

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor doctor          # 檢查 Agent、引擎與連線狀態
yulor connect <url>   # 重連或切換中心
```

<sub>提示：<code>npm i -g happy</code> 安裝的是上游產品，而非 Yulor。</sub>

<details>
<summary>升級、新增帳戶與選用 <code>.env</code> 設定</summary>

Docker 部署執行 `docker compose pull && docker compose up -d`，原始碼部署重跑 `deploy/lmc/up.sh https://lmc.example.com`；新增本機帳戶執行 `deploy/lmc/up.sh --add-account`。

| `.env` 變數 | 用途 |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | 瀏覽器存取的標準 HTTPS 網址（含非預設連接埠）。 |
| `LMC_FILE_SHARE_ORIGIN` | 選用的獨立外部下載連結網域。 |
| `LMC_TRUSTED_PROXIES` | 允許傳遞轉發標頭的反向代理 IP 或網段。 |

請定期備份資料庫、檔案儲存與 `LMC_MASTER_KEY`（並與資料庫備份分開保存）。

</details>

---

<a id="how-it-works"></a>
## 🏗️ 運作原理

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="概念示意圖：多端瀏覽器經自託管 Yulor 中心連接多部執行主機" width="100%" />
  </picture>
  <p><sub>概念示意圖（淺色與深色雙版），下方向量圖為實際系統拓樸。</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-architecture-dark-zh-Hant.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-architecture-light-zh-Hant.svg" />
    <img src="docs/images/i18n/yulor-architecture-light-zh-Hant.svg" alt="Yulor 系統架構圖：瀏覽器工作台透過 HTTPS 與 WebSocket 連接自託管中心，再以出站反向 RPC 調度裝置 Agent" width="100%" />
  </picture>
</div>

- **執行主機零入站連接埠**：裝置 Agent 主動出站建立反向 RPC，只需中心可達。
- **職責分層清晰**：工作階段紀錄及加密檔案留於中心（來源主機離線仍可查看下載），項目代碼始終留在本機。

<details>
<summary>文字 Mermaid 圖與互動式架構圖解</summary>

```mermaid
flowchart TB
    users["用戶 · 獨立帳戶"] <--> browser["瀏覽器工作台 · 桌面 / 平板 / 手機"]
    browser <-->|HTTPS + WebSocket| centre["自託管 Yulor 中心"]
    centre <--> storage[("工作階段 / 任務紀錄與加密檔案儲存")]
    agent["執行主機 · Yulor 裝置 Agent"] <-->|出站連線 + 反向 RPC| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["項目檔案 · 工具 · 模型服務"]
    cli -. "按需設定的工具" .-> memory[("外部記憶服務")]
```

本機互動圖解：[整體架構](docs/diagrams/architecture.html)、[工作階段啟動](docs/diagrams/spawn-session.html)、[加密流程](docs/diagrams/encryption.html)，以及[後端架構](docs/backend-architecture.md)與[CLI 架構](docs/cli-architecture.md)。

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ 保安與私隱

- **分級授權與主機端隔離**：所有資源採明確共享（`read` / `send` / `stop` / `approve` / `configure`），管理員無隱式讀取權；多人共用主機時由主機代理在記憶體隔離各帳戶 MCP 與記憶空間（fail-closed），共享裝置自動鎖定高風險還原與 PTY 終端機。
- **用戶端 E2EE**：工作階段內容與檔案分片於用戶端加密後上載，帳戶根金鑰由 `LMC_MASTER_KEY` 保護（**中心營運者處於信任邊界內**），詳見[加密說明](docs/encryption.md)。
- **100% 自託管控制面**：不依賴 Happy 中繼、強制 App 或上游語音／推送／遙測；Yulor 權限不取代作業系統沙箱。

<details>
<summary>兼容性與已知邊界</summary>

- **瀏覽器優先**：Web 工作台為主力用戶端；原生 iOS / Android / Tauri 分發需替換為自有簽章。
- **執行主機需在線**：關閉瀏覽器不影響 Agent 運行，主機休眠或關機時任務暫停。
- **隔離外部服務**：共用資料庫或記憶端點需於對應外部系統獨立控權。
- **歷史兼容**：部分內部欄位保留 `happy` 命名；舊指令 `yulor gemini` 已棄用，請改用 `yulor agy`。

</details>

<a id="documentation"></a>
## 📚 文件索引

| 主題 | 指南 |
|---|---|
| **安裝、部署與升級** | [简体中文](deploy/lmc/README.zh-CN.md) · [English](deploy/lmc/README.md) |
| **協定與工作階段事件** | [線協定](docs/protocol.md) · [工作階段協定](docs/session-protocol.md) |
| **加密與金鑰管理** | [加密說明](docs/encryption.md) |
| **架構與擴展** | [後端架構](docs/backend-architecture.md) · [CLI 架構](docs/cli-architecture.md) · [多進程模式](docs/multi-process.md) |
| **模型、郵件與配額** | [模型偵測](docs/model-discovery.md) · [可靠郵件](docs/reliable-agent-mail.md) · [無進展診斷](docs/engine-no-progress.md) · [配額連接器](docs/account-quota.md) |
| **參與貢獻** | [貢獻指南](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>倉庫目錄結構</summary>

| 路徑 | 職責 |
|---|---|
| `packages/lmc-app` | Expo / React Native Web 工作台與用戶端加密。 |
| `packages/lmc-server` | Fastify + Socket.IO 中心服務、Prisma/MySQL、存取控制與檔案 API。 |
| `packages/lmc-cli` | 裝置守護程序、引擎封裝、檔案交付、編排與郵件工具。 |
| `packages/lmc-wire` | 共用協定 Schema 與契約定義。 |
| `deploy/docker` &amp; `deploy/lmc` | 獨立 Docker Compose（含選用 Caddy HTTPS）與原始碼部署腳本。 |
| `packages/codium` | 實驗性桌面整合。 |

</details>

---

<div align="center">
  <p>
    <strong>如果 Yulor 幫你順暢統管了多部機器或團隊的 AI 工作流，歡迎點一粒 ⭐ Star 支持！</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="GitHub Star 數" /></a>
  </p>
  <p>
    Yulor 於 2026 年 9 月自 <a href="https://github.com/slopus/happy">Happy</a> 分支演進而來，作為獨立的自託管多引擎協作工作台持續迭代。<br />
    基於 <a href="LICENSE">MIT 授權條款</a> 開源。
  </p>
</div>
