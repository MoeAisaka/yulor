<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/yulor-hero-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/yulor-hero-light.svg" />
  <img src="brand/yulor-hero-light.svg" alt="Yulor · 悠络 — Self-hosted workspace for Claude Code, OpenAI Codex, and Antigravity" width="100%" />
</picture>

<h3>Command Claude Code, Codex &amp; Antigravity across every machine — from one self-hosted control plane.</h3>

<p><strong>Zero subscription markup</strong> · <strong>100% local code &amp; E2EE</strong> · <strong>Multi-agent Hub/Workers</strong> · <strong>30s Docker quick start</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="GitHub Stars" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="Latest Release" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="Docker Image on GHCR" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="CI Status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="MIT License" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/UI_Locales-11_Languages-4f46e5?style=flat-square" alt="11 UI Languages" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 Quick Start</strong></a> ·
  <a href="#who-is-it-for">👥 Who It's For</a> ·
  <a href="#highlights">✨ Highlights</a> ·
  <a href="#comparison">⚖️ Comparison</a> ·
  <a href="#how-it-works">🏗️ Architecture</a> ·
  <a href="#sharing-and-privacy">🛡️ Security</a> ·
  <a href="#documentation">📚 Docs</a>
</p>

<p id="languages">
  <strong>English</strong> ·
  <a href="README.zh-CN.md">简体中文</a> ·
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
  <sub>Formerly <strong>LMC / Link my Cli</strong> (<code>lmc-workspace</code>) — same project &amp; history, existing commands remain compatible (<a href="docs/branding.md">rename notes</a>).</sub>
</p>

</div>

---

Keep your code, repos, and existing **Claude Code, OpenAI Codex, and Antigravity** subscriptions on your own machines—while steering every session, multi-agent team, and 24/7 routine from any browser or phone.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-ui-showcase-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-ui-showcase.png" />
    <img src="docs/images/yulor-ui-showcase.png" alt="Real Yulor Web workspace screenshot: three online machines in the sidebar across Claude Code, Codex, and Antigravity, structured tool execution summary, syntax-highlighted Markdown reply, and unified model/effort/permission composer" width="100%" />
  </picture>
  <p><sub>Actual Yulor Web UI in light &amp; dark themes — multi-machine sidebar, Claude Code / Codex / Antigravity sessions, folded tool activity, and unified model/effort/permission composer (demo fixture data).</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-bento-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-bento-light.png" />
    <img src="docs/images/yulor-bento-light.png" alt="Yulor three-pillar overview: Fleet & Knowledge Governance, Cross-CLI Multi-Agent Mesh, and Multi-Device Continuity with Execution Boundary Guardrails" width="100%" />
  </picture>
</div>

---

<a id="who-is-it-for"></a>
## 👥 Who Is Yulor For

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h3>🖥️ Multi-Machine Power Users</h3>
      <p><em>All your rigs and engines under one roof.</em></p>
      <ul>
        <li>Unify Claude Code, Codex &amp; Antigravity across Mac, Linux &amp; Windows</li>
        <li>Coordinate parallel Workers in isolated Git worktrees</li>
        <li>Track per-host quotas and migrate live sessions in-place</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 Remote &amp; Mobile Builders</h3>
      <p><em>Step away from your desk without pausing.</em></p>
      <ul>
        <li>Full Web UI on phone, tablet, or laptop—zero app install</li>
        <li>Review diffs, annotate plans, and click live previews to fix UI</li>
        <li>Take over shared PTY terminals &amp; run 24/7 daemon routines</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>🛠️ Multi-Device &amp; Team Collaboration</h3>
      <p><em>Own every host, tool &amp; knowledge layer.</em></p>
      <ul>
        <li>Multi-account &amp; shared-host isolation with zero seat caps</li>
        <li>4-Role Capability Marketplace: MCPs, Skills, Workflows &amp; Pinned Contexts</li>
        <li>Host network tunnel setup (FRP/Tailscale/Cloudflare), webhooks, LAN SSH &amp; zero-credential Companion</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **Generous Full Open-Source Edition (MIT)**: Yulor ships **complete and unrestricted** under the MIT license—with **zero license wall and zero seat caps** (and unlimited default host concurrency `0/0/0`). That includes the multi-machine 3-CLI Hub (Hub-by-default with consolidated Living Desk execution unit cards, CLI/quota/concurrency-aware routing &amp; smart auto-archive/scheduled keep-alive), unified member &amp; avatar sidebar, mobile header workbench toolbox, multi-account (Admin / Co-Admin / Member) &amp; shared-host isolation, redesigned 4-role Capability Marketplace (brand Squircle icon rail, unified 4-tab status strip &amp; blind managed secrets), Lucide `1.75px` pure-SVG icon system, sculpted SVG-ring task checklist card, Brotli/`immutable` zero-CLS fast Web loading, host network tunnel setup, webhook bot triggers, Browser Design Mode, line-level diff review, `yulor.yaml` worktrees, custom CLI engines, and passwordless LAN SSH with optional one-click zero-credential Yulor Companion.

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **New in `v2.10.213` (`Agent 1.2.359`)**: **Yulor Executive Desk &amp; Phase-Locked Flowing Topology** (unified top command surface fusing team seats, real-time concurrency/token throughput/traffic KPIs, and digital staff desks; 3-tier continuous GPU-composited relay flow connectors; non-agent intranet telemetry push, cross-center live telemetry federation, and confidential-isolation shield badge), **Seamless Voice Commander HUD &amp; DingTalk Dual Voice** (frosted-glass composer-aware voice HUD with unified composer entry and Command/Dictate switch, Quick Ask inline dictation, plus DingTalk DM Whisper fallback and OGG voice replies), **Dedicated Digital Specialist Service Accounts, Live Roster &amp; Group Collaboration Avatar Stack** (isolated passwordless `__specialist__<id>` service accounts with double-locked read-only shared memory, headless auto-settle guard, sidebar decluttering, Turn-1 live specialist roster injection &amp; proactive `team_specialist`/`team_liaison` collaboration standards, and top-bar overlapping collaborator avatars), **Wildcard Per-App Isolated Hosting &amp; Micro-App Sandbox** (multi-file `.zip` static web bundles and ACL-gated intranet app reverse proxying on unique per-app Origins with 60s single-use tickets, host-only cookies, fail-closed `@mentions`, and pure-MIT `--internal` Docker sandbox tooling), **Concurrency-Hardened Team Figma Bridge &amp; Relay Governance** (Dockerized HMAC-authenticated plugin bridge with multi-replica read load balancing, LRU + Single-Flight coalescing, FIFO primary write queue, personal channel isolation, pre-configured plugin `.zip` downloads, and Marketplace Governance UI), plus **Agent `1.2.359` &amp; UX Upgrades** (hardened LAN SSH/Companion tunnels, member quota mini-indicator, seamless `<canvas>` nine-slice bubbles, empty-composer `Enter` prediction send &amp; queue promote, and auto-balance engine grant pre-filtering).
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ See It in Action

<table>
  <tr>
    <td width="44%" valign="middle">
      <h3>⚡ Dynamic Compute Cluster, Auto-Drain &amp; Live Migration</h3>
      <p>Pick <strong>Auto · Compute Cluster</strong> to route sessions dynamically across online hosts by quota headroom, weekly reset horizon, concurrency limits, egress health, and host network tags—while an <strong>AES-256-GCM turn-delta vault</strong>, automatic egress-failure draining, and one-click member cross-device migration keep native threads intact with zero dropped turns.</p>
    </td>
    <td width="56%" valign="middle">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="Yulor Dynamic Compute Cluster demo: scoring nodes by quota, concurrency, egress health, and weekly reset horizon, then draining an active session seamlessly across hosts" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="56%" valign="middle">
      <img src="docs/images/features/workbench-stage-review.webp" alt="Yulor Right Stage Workbench demo: Files, Markdown Review inline annotations, live Workers status, and segmented Context Window Breakdown" width="100%" />
    </td>
    <td width="44%" valign="middle">
      <h3>🧭 3-Tab Stage Workbench, Markdown Review &amp; Context</h3>
      <p>Inspect <strong>Files</strong>, leave inline annotations in <strong>Markdown Review</strong> mode, preview Office / PDF / SVG / HTML artifacts, monitor bound <strong>Workers</strong> side-by-side, and track live <strong>Context Window Breakdown</strong> (Cache / Chat / Tools / System) without leaving your chat.</p>
    </td>
  </tr>
  <tr>
    <td width="44%" valign="middle">
      <h3>📦 Smart File Delivery &amp; Remote Folder Save</h3>
      <p>Every published file card cleanly separates <strong>Download here</strong> (instant browser download) from <strong>Save to device…</strong>—pick any online host, browse remote folders live, set per-machine default download paths, and choose Save only, Reveal in folder, or Open with default app (atomic <code>O_EXCL | O_NOFOLLOW</code> writes).</p>
    </td>
    <td width="56%" valign="middle">
      <img src="docs/images/features/smart-file-delivery.webp" alt="Yulor Smart File Delivery demo: file card menu separating Download here and Save to device with live remote folder browsing and default folder setting" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="56%" valign="middle">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="Yulor Usage Dashboard demo: 2x2 aligned quota cards, sliding period pills, cross-center concurrency sync, and 1-click default member approval" width="100%" />
    </td>
    <td width="44%" valign="middle">
      <h3>📊 2×2 Quota Grid, Live Dispatch &amp; Generic OIDC / DingTalk SSO</h3>
      <p>Compare multi-host subscription pools in a balanced <strong>2×2 quota grid</strong> with live dispatch heatmaps and smooth controls; enable optional pure-MIT <strong>Generic OIDC / OAuth2 SSO</strong> (Ory Hydra, Keycloak, Authentik, Okta, etc. with PKCE S256, JWKS &amp; unified logout) or <strong>DingTalk SSO</strong> in Admin Settings with a clean 11-language pending-approval screen and <strong>1-click member approval</strong>.</p>
    </td>
  </tr>
  <tr>
    <td width="44%" valign="middle">
      <h3>🎯 Browser Design Mode (Click to Edit UI)</h3>
      <p>Toggle <strong>Design Mode</strong> inside Yulor's isolated Remote Browser, click any rendered element to capture its CSS selector, React component, dimensions, and computed styles (with automatic password/OTP redaction), and <strong>insert or dispatch</strong> a structured UI-edit prompt straight to your active Agent.</p>
    </td>
    <td width="56%" valign="middle">
      <img src="docs/images/features/browser-design-mode.webp" alt="Yulor Isolated Browser Design Mode demo: click element to highlight selector and styles, then send straight to the Agent" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="56%" valign="middle">
      <img src="docs/images/features/diff-line-review.webp" alt="Yulor Line-Level Diff Review demo: click any diff line to add annotations and send structured rework feedback directly to the Agent" width="100%" />
    </td>
    <td width="44%" valign="middle">
      <h3>💬 Line-Level Diff Review → 1-Click Rework</h3>
      <p>Click any changed line—both in the <strong>PR-style Changes panel</strong> and in <strong>inline chat tool diffs</strong>—to leave targeted review annotations, collect comments across files, and send structured <code>path:line</code> feedback directly back to the Agent in one click.</p>
    </td>
  </tr>
  <tr>
    <td width="44%" valign="middle">
      <h3>⚙️ Zero-Touch <code>yulor.yaml</code> Worktrees</h3>
      <p>Keep parallel Agents cleanly isolated without manual environment setup. Repo-root <strong><code>yulor.yaml</code></strong> auto-copies local <code>.env</code> files (strictly confined inside the repo root), symlinks build caches, and executes <code>scripts.setup</code> / <code>scripts.teardown</code> whenever Yulor spawns or cleans up a Git worktree.</p>
    </td>
    <td width="56%" valign="middle">
      <img src="docs/images/features/yulor-yaml-worktree.webp" alt="Yulor yulor.yaml automatic Git Worktree setup demo" width="100%" />
    </td>
  </tr>
  <tr>
    <td width="56%" valign="middle">
      <img src="docs/images/features/custom-cli-engines.webp" alt="Yulor Pluggable Custom CLI Agent Slots alongside Claude Code, Codex, and Antigravity" width="100%" />
    </td>
    <td width="44%" valign="middle">
      <h3>🧩 Built-In Drivers + Pluggable CLI Agents</h3>
      <p>Run <strong>Claude Code</strong>, <strong>OpenAI Codex</strong>, and <strong>Antigravity</strong> natively across macOS, Linux, and Windows—and plug in <strong>Qwen Code</strong>, <strong>Kimi CLI</strong>, <strong>OpenCode</strong>, <strong>Gemini CLI</strong>, <strong>Aider</strong>, or any custom terminal agent per host with live binary detection.</p>
    </td>
  </tr>
</table>

<br />

## 🛠️ Core Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ Unified Fleet, Member Sidebar &amp; LAN Companion</h3>
      Manage <strong>Claude Code</strong>, <strong>Codex</strong>, and <strong>Antigravity</strong> across macOS, Linux, and Windows in a <strong>unified member-and-avatar sidebar</strong> (device badges per session, unlimited default concurrency), with fast indexed 5h/monthly usage analytics, <strong>host tunnel setup</strong>, and <strong>multi-PC passwordless LAN SSH + optional zero-credential Yulor Companion</strong>.
    </td>
    <td width="50%" valign="top">
      <h3>📚 Redesigned Capability Marketplace &amp; Blind Secrets</h3>
      Organize <strong>MCP servers, Skills, slash Workflows, and Pinned Contexts</strong> across 4 roles—featuring authentic brand Squircle icons, a cross-category Enabled icon rail, minimalist underline tabs with a unified 4-tab status strip, zero-box lists with a unified detail overlay, floating mobile search, admin Required/Optional/Disabled policies, blind managed secrets, and live token estimates.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 Hub-by-Default, Consolidated Worker Cards &amp; Smart Routing</h3>
      Every session is a Hub by default with <strong>consolidated Living Desk execution unit cards</strong> (worker reports, in-window notes, and Hub reviews all fold cleanly inside the card), smart auto-archive (15s after acceptance / 60s after report / 3m idle, with automatic keep-alive for scheduled routines) &amp; wake-first reuse, <strong>CLI / model / quota / concurrency-aware routing</strong>, <code>yulor.yaml</code> worktrees, webhooks, and <strong>24/7 daemon routines</strong>.
    </td>
    <td width="50%" valign="top">
      <h3>🎨 Crafted Web UI, Lucide SVG Icons &amp; Fast Zero-CLS Loading</h3>
      Unified zero-dependency <strong>Lucide <code>1.75px</code> pure-SVG icons</strong>, a <strong>sculpted inline task checklist card</strong> (live SVG progress ring &amp; vertical spine), 60fps smooth expand/collapse motion, Browser Design Mode, line-level diff annotations, mobile workbench toolbox, split sessions, <strong>11 locales</strong>, 4 themes, plus Brotli-11/`immutable` caching &amp; zero-flash first paint.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 Multi-Device Continuity &amp; Live Migration</h3>
      Pick up any active session from desktop, tablet, or phone with zero app install while code and processes stay running on the host; step into a <strong>native PTY terminal</strong> (OAuth/2FA), share expiring E2EE files, or <strong>migrate live sessions in-place</strong> between your machines.
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Execution Boundaries &amp; 30s Self-Hosted Setup</h3>
      Monitor permission tiers, context occupancy, no-progress watchdogs, file checkpoints, and per-hunk reverts—plus per-session Bearer-authenticated local MCP, client-side E2EE, zero inbound ports, and 30-second Docker + optional <strong>Caddy auto-HTTPS</strong> deployment.
    </td>
  </tr>
</table>

<details>
<summary>Full capability matrix (6 domains · 21 open-source capabilities)</summary>

<br />

| Domain | Capability | Key Details | Scope |
|---|---|---|---|
| **Fleet &amp; Team** | **Unified Subscriptions, Custom CLIs &amp; Multi-Host Control** | First-class Claude Code, OpenAI Codex, and Google Antigravity drivers with live model discovery, per-host subscription slots, plus pluggable custom CLI slots (Qwen Code, Kimi CLI, OpenCode, Gemini CLI, Aider, etc.) | `macOS · Linux · Win` |
| **Fleet &amp; Team** | **Multi-Account &amp; Shared-Host Isolation (Zero Seat Caps)** | Invite-only multi-account workspaces with per-member shared-host directory confinement, unified member-and-avatar session sidebar across admin &amp; member views, and unlimited default concurrency (`0/0/0`) with optional per-host caps | `Zero License Wall` |
| **Fleet &amp; Team** | **Host Network Tunnel Setup, LAN SSH &amp; Companion v1.6.0** | One-click tunnel setup (`FRP` / `Tailscale` / `Cloudflare Tunnel`), guided passwordless LAN SSH (`manage_lan_ssh`), multi-member SHA-256 isolated Yulor Companion v1.6.0 (15m pooled SSH tunnels, lightweight OS auto-start, allowlisted `127.0.0.1` local HTTP proxy, remembered `defaultWorkspaces`, hot-join &amp; ref-counted uninstall), and optional self-hosted LAN asset acceleration (`deploy/lmc/fetch-lan-assets.sh`) with automatic online fallback | `macOS · Linux · Win` |
| **Fleet &amp; Team** | **Live Dispatch Heatmap, Usage &amp; Quota Analytics** | Grounded 5-hour official rolling windows, monthly heatmaps, live per-machine session breakdowns &amp; 24h/daily dispatch load heatmaps, per-model/host/user token breakdowns, and lineage-aware bidirectional Claude credentials sync on Windows/Linux | `Multi-Host · Local` |
| **Capabilities &amp; Context** | **4-Role Capability Marketplace, Live MCP Probing &amp; Hot-Refresh** | Manage MCPs (HTTP/SSE &amp; Stdio), Skills, slash Workflows, and Pinned Contexts with brand Squircle icons, live pinned-IP SSRF-safe MCP connectivity probing (`Test` / `manage_extensions(probe)`), 5-minute throttled 3-engine mid-session catalog hot-refresh, server-restart MCP retention, blind managed secrets, audience-bound HMAC caller identity assertions (`${yulor:identityToken}`), and live token estimates | `All Engines` |
| **Capabilities &amp; Context** | **Host &amp; Personal-PC Workspace Skill Discovery + `/` Autocomplete** | Auto-discovers host and bound personal-PC workspace skills (`.claude`, `.agents`, `.codex`, `.cursor`) right into `/` fuzzy autocomplete alongside enabled Marketplace skills, plus contextual Prompt Suggestions &amp; Optimizer | `Full Web UI` |
| **Cross-CLI &amp; Agents** | **Hub-by-Default &amp; Consolidated Living Desk Worker Cards** | Every session is a Hub by default with inline Living Desk execution unit cards that absorb worker reports, in-window messages, and Hub review verdicts cleanly in one place (stationary orbital border, role monogram avatars, engine badges &amp; 1-tap Stop), smart auto-archive (15s accepted / 60s reported / 3m idle) with automatic scheduled-task keep-alive &amp; wake-first reuse | `Multi-Host · Parallel` |
| **Cross-CLI &amp; Agents** | **CLI / Model / Quota / Concurrency-Aware Routing** | Hubs inspect live machine CLI status, model/effort catalogs, cross-machine merged quotas, and host/account concurrency headroom to stay DIRECT when faster/cheaper or delegate when clean context, distinct model strength, quota savings, or parallelism pays off | `Claude · Codex · Agy` |
| **Cross-CLI &amp; Agents** | **Zero-Touch `yulor.yaml` Git Worktrees** | Automatically copies confined repo-local files (e.g. `.env`), symlinks caches, and runs `scripts.setup` / `scripts.teardown` when creating or cleaning isolated worktrees | `Isolated Branches` |
| **Cross-CLI &amp; Agents** | **Cross-Session Mail, Webhooks &amp; 24/7 Routines** | Durable cross-session/cross-host mail, signed DingTalk / Yunxiao / GitHub / generic HMAC webhook bot triggers (`/v1/lmc/hooks/:id`), and 24/7 unattended daemon cron routines with CAS deduplication | `Unattended · 24/7` |
| **Continuity &amp; Terminal** | **Zero-Install Continuity, Fast WAN Loading &amp; Unified Mobile Header** | Lean on-demand Web bundles (lazy Mermaid/locales/CodeEditor), Brotli-11/Zstd-19 precompression, 1-year `immutable` static caching, zero-flash first paint (`CLS = 0`), 4-mode sidebar session sort, 0px zero-shift send/queue feedback, unified single mobile `...` header menu, and cross-device synced interactive panel modals | `Desktop / Mobile Web` |
| **Continuity &amp; Terminal** | **In-Place Migration &amp; Self-Healing Cluster Auto-Drain** | Right-click migration for both owner hosts (5-tier workspace sync) and member shared-device/cluster sessions (auto-select best healthy peer or explicit authorized target), plus automatic egress-failure cluster draining with 90s wedged-turn recovery | `Cross-Host · Cross-OS` |
| **Continuity &amp; Terminal** | **Isolated Browser Design Mode &amp; QA Diagnostics** | Low-latency WebP isolated browser handoff with click-to-pick **Design Mode** (CSS selector, React component, styles, secret redaction) plus `browser_inspect_diagnostics` (Console Errors, JS exceptions, 4xx/5xx &amp; slow requests) | `Desktop / Mobile Web` |
| **Continuity &amp; Terminal** | **Interactive Native PTY Terminal** | Step into a real interactive PTY in the browser for OAuth, 2FA, SSH, or manual commands, then hand control smoothly back to the agent | `Owned Hosts · Web` |
| **Web UI &amp; Review** | **Lucide Pure-SVG Icon System, Task Checklist Card &amp; 60fps Motion** | Zero-dependency Lucide `1.75px` rounded-stroke pure-SVG icons (`YulorIcon`) across header, composer, execution timeline, settings, and Marketplace; sculpted inline task checklist card with live SVG progress ring &amp; vertical timeline spine; 60fps smooth expand/collapse motion | `Full Web UI` |
| **Web UI &amp; Review** | **Line-Level Inline &amp; Git Diff Review** | Click any changed line in both inline chat tool diffs and the PR-style Changes panel to add annotations and send structured `path:line` rework prompts straight to the Agent | `Full Web UI` |
| **Web UI &amp; Review** | **Inline Plan Annotations, Safe Interactive HTML &amp; Panels** | Versioned Markdown plans with step-level inline comments, default zero-same-origin safe interactive HTML file preview (with Interactive/Static toggle), bidirectional HTML panels (`window.lmc.submit`), and a unified cross-session Review Queue | `Full Web UI` |
| **Web UI &amp; Review** | **Split Sessions &amp; Message Forking** | `Alt + click` side-by-side dual sessions, branch/fork from any earlier message, text-selection quotes, and side-thread follow-ups | `Desktop Web` |
| **Web UI &amp; Review** | **Rich Copy, Share Cards &amp; Reflect** | One-click rich-text copy (preserves formatting in Notion / Word / Feishu), HD share image cards, `Cmd/Ctrl+F` search, and Reflect workspace recaps | `Full Web UI` |
| **Web UI &amp; Review** | **Encrypted Files &amp; Expiring Links** | Persistent E2EE deliverables (`publish_file` / `share_file`) with inline modal previews and optional time-limited anonymous download links | `E2EE · Full Web UI` |
| **Boundaries &amp; Security** | **Checkpoints, Watchdogs &amp; E2EE Self-Hosting** | Per-session permission tiers, no-progress stall watchdogs, file checkpoints &amp; per-hunk revert, per-session Bearer-auth local MCP, client-side E2EE, zero inbound ports, 30s Docker deploy | `100% Self-Hosted` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ How Yulor Compares

| | Raw CLI | Desktop AI IDE | Cloud SaaS | **Yulor (MIT · Self-Hosted)** |
|---|---|---|---|---|
| **Subscriptions &amp; Fleet** | Scattered per host | Per-seat desktop | Cloud + markup | **All CLI plans &amp; shared hosts in one hub (zero seat cap)** |
| **Capabilities &amp; Context** | Manual per laptop | Local workspace | Vendor cloud | **Unified MCPs, Skills, Workflows, Contexts &amp; Policies** |
| **Cross-CLI &amp; Agents** | Isolated tabs | Single engine | Single vendor | **3-CLI interop · Hub/Worker · session mail** |
| **Web UI &amp; Continuity** | SSH / tmux only | Desktop bound | Web-first | **Easy full Web UI · multi-device · isolated browser** |
| **Boundaries &amp; Safety** | No guardrails | Manual watching | Code leaves host | **Checkpoints · watchdogs · E2EE · code stays local** |
| **Unattended 24/7** | Stops on exit | Foreground app | Extra billing | **24/7 daemon routines · CAS dedup · Review Queue** |

> [!NOTE]
> Execution machines keep your repos, dependencies, and CLI subscriptions locally. Switching browsers never moves local files or processes, and cross-engine handoffs pass explicit structured task context.

---

<a id="quick-start"></a>
## 🚀 Quick Start

Requires **Docker** (centre), **Node.js 20+** (execution machines), and any modern browser.

### 1. Start the centre (Interactive Guided Wizard or One-Liner)

```sh
# Recommended: Interactive bilingual guided wizard (macOS / Linux / NAS)
# Walks through preflight checks, Local / LAN / Caddy HTTPS / Proxy·Tunnel, Built-in or External MySQL
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh
```

```powershell
# Windows Server / PC (PowerShell) — Interactive bilingual guided wizard
irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.ps1 | iex
```

```sh
# Non-interactive one-liners:
# Local 30-second trial (http://localhost:4193)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# Public domain with automatic Caddy HTTPS
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> Prefer clicking options before running commands? Open the zero-dependency **Visual Deployment Config Generator** ([`docs/setup-wizard.html`](docs/setup-wizard.html)) in any browser to pick your topology and download `docker-compose.yml` + `.env` + reverse proxy snippets directly. Once started, open the printed setup link (`/?setup=...&lang=...`) to choose from 11 UI languages, create your owner account, and follow the live **0-to-1 Web Onboarding Workbench**.

<details>
<summary>Alternative: standalone Compose file or build from source</summary>

Copy [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) and [`.env.example`](deploy/docker/.env.example), or build from source:

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

See the [deployment guide](deploy/lmc/README.md) for custom reverse proxies, backups, and upgrades.

</details>

### 2. Connect an execution machine (with CLI readiness check & optional boot auto-start)

```sh
# macOS / Linux (Node.js 20+) — installs CLI, persists PATH, pairs & checks AI CLIs
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com

# Or launch full interactive setup wizard (centre probe + pair + CLI scan + boot auto-start):
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --setup
```

```powershell
# Windows (PowerShell)
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
# Or interactive wizard: $env:YULOR_SETUP="1"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

Replace `https://yulor.example.com` with `http://localhost:4193` for local trials. Enable user-level boot auto-start (no `sudo`) anytime with `yulor daemon install`.

> [!IMPORTANT]
> Install and sign into your CLI engines on each host first—**Yulor does not replace provider accounts or subscriptions.**

### 3. Start working

Open the centre in any browser, or launch directly from a terminal:

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor setup           # Interactive execution-machine setup + boot auto-start
yulor daemon install  # Enable user-level boot auto-start (no sudo)
yulor doctor          # Check agent, engines, and connectivity
yulor connect <url>   # Reconnect or switch centres later
```

<sub>Note: <code>npm i -g happy</code> installs the upstream project, not Yulor.</sub>

<details>
<summary>Updates and optional <code>.env</code> variables</summary>

Update Docker with `docker compose pull && docker compose up -d`, or source installs with `deploy/lmc/up.sh https://lmc.example.com`.

| `.env` variable | Purpose |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | Canonical HTTPS URL used by browsers (include non-default port if any). |
| `LMC_FILE_SHARE_ORIGIN` | Optional separate origin for external file-download links. |
| `LMC_LAN_ASSET_ORIGIN` | Optional origin override for self-hosted LAN OpenSSH/Node.js installers (`deploy/lmc/fetch-lan-assets.sh`). |
| `LMC_OIDC_*` | Optional generic OIDC / OAuth2 SSO presets (`LMC_OIDC_ENABLED`, `LMC_OIDC_ISSUER`, `LMC_OIDC_CLIENT_ID`, `LMC_OIDC_CLIENT_SECRET`, etc.; also editable live in Admin Settings). |
| `LMC_TRUSTED_PROXIES` | Trusted reverse-proxy IPs or CIDRs for forwarded headers. |

Back up the database, file storage, and `LMC_MASTER_KEY` (stored separately from DB backups).

</details>

---

<a id="how-it-works"></a>
## 🏗️ How It Works

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="Concept illustration of browser devices connected through a self-hosted Yulor centre to multiple execution machines" width="100%" />
  </picture>
  <p><sub>Concept illustration (light &amp; dark editions). Actual topology below.</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-architecture-light.svg" />
    <img src="docs/images/yulor-architecture-light.svg" alt="Yulor system architecture: Browser workspaces connect over HTTPS and WebSocket to a self-hosted centre relaying outbound reverse RPC to device agents" width="100%" />
  </picture>
</div>

- **Zero inbound ports on hosts.** Device agents connect outbound over reverse RPC—only the centre needs to be reachable.
- **Clean layer separation.** Session logs and encrypted files persist in the centre even when hosts go offline; source code never leaves your machines.

<details>
<summary>Text Mermaid diagram &amp; interactive architecture views</summary>

```mermaid
flowchart TB
    users["People · individual accounts"] <--> browser["Browser workspace · desktop / tablet / phone"]
    browser <-->|HTTPS + WebSocket| centre["Self-hosted Yulor centre"]
    centre <--> storage[("Session / task records and encrypted file storage")]
    agent["Execution machines · Yulor device agents"] <-->|Outbound connection + reverse RPC| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["Project files · tools · model providers"]
    cli -. "Optional configured tools" .-> memory[("External memory service")]
```

Local interactive diagrams: [architecture](docs/diagrams/architecture.html), [session-start](docs/diagrams/spawn-session.html), [encryption](docs/diagrams/encryption.html), plus [centre architecture](docs/backend-architecture.md) and [CLI architecture](docs/cli-architecture.md).

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ Security & Privacy

- **Multi-account isolation, generic OIDC SSO, signed MCP identity &amp; authenticated local MCP.** Supports invite-only multi-account workspaces with per-member shared-host workspace confinement, optional zero-dependency `node:crypto` OIDC/OAuth2 SSO (asymmetric JWKS, PKCE S256 &amp; RP-initiated logout) and DingTalk SSO, blind encrypted managed secrets, pinned-IP SSRF/DNS-rebinding-safe MCP probing, admin-only audience-bound HMAC caller identity assertions (`${yulor:identityToken}`) for team HTTP/SSE MCP gateways, optional host tunnel setup, per-session 32-byte Bearer tokens for localhost MCP, co-admin capability delegation without exposing private sessions, loopback/link-local &amp; anti-reverse-proxy guards for LAN SSH, and zero-credential multi-member SHA-256 isolated Yulor Companion v1.6.0 (with allowlisted `127.0.0.1` local HTTP proxying).
- **Client-side E2EE.** Session content and file chunks encrypt before upload; account root keys are sealed by `LMC_MASTER_KEY` (**centre operator is inside the trust boundary**). See [encryption details](docs/encryption.md).
- **100% self-hosted control plane.** No Happy relay, mandatory mobile app, upstream voice, push, or telemetry; Yulor permissions are not an OS sandbox.

<details>
<summary>Compatibility &amp; known limits</summary>

- **Browser first.** Web is the primary client; native iOS, Android, and Tauri builds require your own signing config.
- **Keep hosts awake.** Browsers can close while agents run, but sleeping or powered-off hosts pause live execution.
- **Isolate external services.** Shared databases or memory services require their own account/project boundaries.
- **Legacy compatibility.** Some internal scripts retain `happy` naming; `yulor gemini` is deprecated in favor of `yulor agy`.

</details>

<a id="documentation"></a>
## 📚 Documentation

| Topic | Guide |
|---|---|
| **Install, deploy &amp; update** | [English](deploy/lmc/README.md) · [简体中文](deploy/lmc/README.zh-CN.md) |
| **Protocol &amp; sessions** | [Wire protocol](docs/protocol.md) · [Session protocol](docs/session-protocol.md) |
| **Encryption &amp; keys** | [Encryption](docs/encryption.md) |
| **Architecture &amp; scaling** | [Backend](docs/backend-architecture.md) · [CLI](docs/cli-architecture.md) · [Multi-process](docs/multi-process.md) |
| **Models, mail &amp; quotas** | [Model discovery](docs/model-discovery.md) · [Reliable mail](docs/reliable-agent-mail.md) · [No-progress](docs/engine-no-progress.md) · [Quotas](docs/account-quota.md) |
| **Contribute** | [Contributing](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>Repository layout</summary>

| Path | Role |
|---|---|
| `packages/lmc-app` | Expo / React Native Web workspace and client-side encryption. |
| `packages/lmc-server` | Fastify + Socket.IO centre, Prisma/MySQL, ACLs, and file APIs. |
| `packages/lmc-cli` | Device daemon, engine wrappers, file delivery, orchestration, and mail. |
| `packages/lmc-wire` | Shared protocol schemas and contracts. |
| `deploy/docker` &amp; `deploy/lmc` | Standalone Docker Compose (with optional Caddy HTTPS) and source deploy scripts. |
| `packages/codium` | Experimental desktop integration. |

</details>

---

<div align="center">
  <p>
    <strong>If Yulor levels up your multi-machine or team AI workflow, give it a ⭐ on GitHub!</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="GitHub Stars" /></a>
  </p>
  <p>
    Yulor forked <a href="https://github.com/slopus/happy">Happy</a> in September 2026 and evolves independently as a self-hosted multi-engine workspace.<br />
    Released under the <a href="LICENSE">MIT License</a>.
  </p>
</div>
