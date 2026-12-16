<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/i18n/yulor-hero-dark-ja.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/i18n/yulor-hero-light-ja.svg" />
  <img src="brand/i18n/yulor-hero-light-ja.svg" alt="Yulor · 悠絡 — Claude Code、OpenAI Codex、Antigravity 向けセルフホスト・ワークスペース" width="100%" />
</picture>

<h3>全マシンの Claude Code・Codex・Antigravity を、1 つのセルフホスト・コントロールプレーンで統括。</h3>

<p><strong>サブスク上乗せゼロ</strong> · <strong>ソース 100% ローカル＋E2EE</strong> · <strong>マルチエージェント編成</strong> · <strong>30 秒 Docker 起動</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="GitHub Stars" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="最新リリース" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="GHCR Docker イメージ" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="CI ステータス" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="MIT ライセンス" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/UI_言語-11_言語対応-4f46e5?style=flat-square" alt="11 言語対応" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 30 秒クイックスタート</strong></a> ·
  <a href="#who-is-it-for">👥 対象ユーザー</a> ·
  <a href="#highlights">✨ 主な特長</a> ·
  <a href="#comparison">⚖️ 比較</a> ·
  <a href="#how-it-works">🏗️ アーキテクチャ</a> ·
  <a href="#sharing-and-privacy">🛡️ セキュリティ</a> ·
  <a href="#documentation">📚 ドキュメント</a>
</p>

<p id="languages">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文（台灣）</a> ·
  <a href="README.zh-HK.md">繁體中文（香港）</a> ·
  <a href="README.zh-MO.md">繁體中文（澳門）</a> ·
  <a href="README.zh-SG.md">简体中文（新加坡）</a><br />
  <strong>日本語</strong> ·
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ru.md">Русский</a>
</p>

<p>
  <sub>旧称 <strong>LMC / Link my Cli</strong>（<code>lmc-workspace</code>）—— 同一プロジェクトと履歴を引き継ぎ、既存コマンド・設定も互換（<a href="docs/branding.md">名称変更について</a>）。</sub>
</p>

</div>

---

コード・リポジトリ・既存の **Claude Code、OpenAI Codex、Antigravity** サブスクリプションはすべて自分のマシンに置いたまま。どのブラウザやスマホからでもセッションの継続、マルチ Agent 編成、24/7 常駐ルーチンを実行できます。

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-ui-showcase-dark-ja.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-ui-showcase-light-ja.png" />
    <img src="docs/images/i18n/yulor-ui-showcase-light-ja.png" alt="Yulor Web ワークスペースの実画面スクリーンショット：Claude Code・Codex・Antigravity にまたがる 3 台のオンラインマシン、折りたたみ実行サマリー、コードブロック付き返信、統合モデル／思考／権限コンポーザー" width="100%" />
  </picture>
  <p><sub>実際の Yulor Web UI（ライト＆ダーク）— マルチマシン・サイドバー、3 エンジンセッション、折りたたみツール実行履歴、統合モデル／思考／権限コンポーザー（デモデータ）。</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-bento-dark-ja.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-bento-light-ja.png" />
    <img src="docs/images/i18n/yulor-bento-light-ja.png" alt="Yulor 3 つの柱：艦隊＆知識統制、クロス CLI マルチエージェント網、マルチ端末継続＆実行境界監視" width="100%" />
  </picture>
</div>

---

<a id="who-is-it-for"></a>
## 👥 こんな方におすすめ

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h3>🖥️ マルチマシン開発者</h3>
      <p><em>複数マシンと 3 エンジンを一画面で統括</em></p>
      <ul>
        <li>Mac / Linux / Windows の 3 エンジンを一元管理</li>
        <li>ハブから並列 Worker と隔離 Worktree を展開</li>
        <li>マシン別クォータ把握＆ライブセッション原地移行</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 リモート＆モバイル開発者</h3>
      <p><em>デスクを離れても作業を止めない</em></p>
      <ul>
        <li>スマホ・タブレット・ブラウザでアプリ不要の継続操作</li>
        <li>Diff 確認、プラン行内注釈、プレビュー要素クリック修正</li>
        <li>共有 PTY 端末のワンクリック引継＆ 24/7 定時監視</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>🛠️ マルチマシン＆チーム共有コラボ</h3>
      <p><em>複数マシンも共有ホストもフルオープンで一元管理</em></p>
      <ul>
        <li>複数アカウント＆共有ホスト隔離（席数上限・ライセンス壁ゼロ）</li>
        <li>4 ロール能力マーケットプレイス：MCP・Skills・ワークフロー・盲管理シークレット</li>
        <li>ホストネットワーク・トンネル設定（FRP/Tailscale/Cloudflare）、Webhook、LAN SSH＆ゼロ認証 Companion</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **完全オープンソース版（MIT・ライセンス制限なし）**：本リポジトリは **Yulor の全機能** を MIT ライセンスで無制限に提供します（ライセンス壁・席数上限ゼロ、同時実行上限もデフォルト無制限 `0/0/0`）。複数マシンの 3-CLI ハブ（デフォルトハブ、報告・検収を統合した Living Desk 実行カード、CLI/クォータ/並列数ルーティング、自動アーカイブ＆定期タスク常駐保活）、メンバー統合サイドバー＆モバイルツールボックス、複数アカウント（管理者／副管理者／メンバー）・共有ホスト隔離、ブランド Squircle 刷新版 4 ロール Capability Marketplace（4 タブ統一ステータス帯＆盲管理シークレット）、Lucide `1.75px` 純 SVG アイコン体系、SVG 進捗リング付きタスクカード、Brotli/`immutable` ゼロ CLS 高速ロード、ホストトンネル設定、Webhook、隔離ブラウザ Design Mode、インライン Diff レビュー、カスタム CLI エンジン、LAN パスワードレス SSH およびワンクリック導入可能なゼロ認証 Yulor Companion をすべて含みます。

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **`v2.10.29` マイルストーン新機能（`Agent 1.2.279`）**：**純 MIT 汎用 OIDC / OAuth2 SSO＆統合ログアウト**（依存ゼロの `node:crypto` 非対称 JWKS 検証、PKCE S256、`end_session_endpoint` 統合ログアウト、`LMC_OIDC_*` 環境変数プリセット＆管理画面ホット設定、パスワードおよび DingTalk SSO との完全共存）、**自己修復コンピュートクラスター＆メンバー右クリック移行**（出口障害の自動ドレインと 90 秒スタックターン回復、古い実行カウントの遅延回収、クラスターホストのネットワーク親和タグ、共有・クラスターセッションの右クリック移行）、**Yulor Companion v1.6.0＆LAN 高速配信**（15 分キープアライブ SSH トンネルプール、軽量 OS 自動起動、許可リスト制 `127.0.0.1` ローカル HTTP プロキシ `allowedLocalPorts`、既定ワークスペース記憶、マルチメンバー SHA-256 分離＆`$DATA_DIR/assets/` LAN 加速）、**マーケットプレイス MCP 疎通プローブ・3 エンジン熱更新＆最新 CLI 対応**（IP 固定 SSRF/DNS リバインディング対策プローブ、サーバー再起動時の MCP 保持、5 分スロットル熱更新、Antigravity 1.5.31 ACP `/usage`・コンテキスト連携、Codex 動的 `isDefault` モデル、Claude 2.1.347+ バックグラウンドタスク強化、ホスト横断履歴参照）、および**安全なインタラクティブ HTML プレビュー＆UI 刷新**（同一オリジンなしの安全なインタラクティブ HTML プレビュー、11 言語対応の承認待ち画面刷新、遅延ゼロのクォータ展開、統一モノクロ送信フィードバック）。

### ✨ インタラクティブ・デモ

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="⚡ 動的クラスター＆無停止ドレイン" width="100%" /><br />
      <sub><strong>⚡ 動的クラスター＆無停止ドレイン</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/workbench-stage-review.webp" alt="🧭 3タブ・ワークベンチ＆レビュー" width="100%" /><br />
      <sub><strong>🧭 3タブ・ワークベンチ＆レビュー</strong></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/smart-file-delivery.webp" alt="📦 スマート配信＆リモート保存先" width="100%" /><br />
      <sub><strong>📦 スマート配信＆リモート保存先</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="📊 2×2 クォータ＆チーム承認" width="100%" /><br />
      <sub><strong>📊 2×2 クォータ＆チーム承認</strong></sub>
    </td>
  </tr>
</table>
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ 主な特長

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ AI 契約・Agent サーバ・ユーザーの一元管理</h3>
      <strong>Claude Code</strong>・<strong>Codex</strong>・<strong>Antigravity</strong>（macOS / Linux / Windows）をネイティブ統合。マシン別サブスク枠と実台帳ベースの 5 時間／月間クォータに加え、デフォルト非公開アカウント、細粒度 ACL、招待プリセット、管理者別グループ表示を備えます。
    </td>
    <td width="50%" valign="top">
      <h3>📚 グローバルルール・Skills・文脈・知識ベースの統合管理</h3>
      チーム共通のルール、Skills、構造化文脈、外部メモリ／知識ベース（MCP）を実行機側で一元管理し、各自の環境構築を不要化。共有機では<strong>ホスト側メモリ内ポリシープロキシ</strong>でアカウント別に MCP とメモリを強制分離（<code>.mcp.json</code>・グローバルスキル遮断）します。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 クロス CLI 連携・主控／実行ノード分担＆セッション間通信</h3>
      3 つの CLI エンジン間で構造化文脈を自在にリレー。ハブ主控から複数台の実行ノードへ並列委任（<strong>ネイティブ Git Worktree 隔離</strong>）し、永続メールと関連ログ参照でセッション同士が自律連携。<strong>24/7 デーモン定期ルーチン</strong>も無人稼働します。
    </td>
    <td width="50%" valign="top">
      <h3>🎨 直感的な Web UI＆高密度レビュー作業台</h3>
      SSH／tmux 不要で、ライブアプリプレビュー（<strong>画面要素クリックで UI 修正指示</strong>）、構造化プラン行内コメント、双方向 HTML パネル、<strong>2 セッション並列分割</strong>、任意地点 Fork、書式保持コピー＆ HD カード、<strong>11 言語</strong>・4 テーマ、4K@120Hz 背景自動停止まで完結。
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 マルチ端末シームレス継続＆その場でのマシン間移行</h3>
      PC・タブレット・スマホのブラウザからアプリ不要で同じセッションへ即座に合流でき、コードやプロセスは実行機上で途切れず継続。<strong>共有 PTY 端末</strong>（OAuth／2FA）、期限付き暗号化ファイル、さらに<strong>稼働中セッションの別ホストへのその場移行</strong>にも対応。
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ セッション実行境界の監視＆30 秒セルフホスト導入</h3>
      権限レベル・コンテキスト使用率・無進展ウォッチドッグ・ファイルチェックポイント・ハンク戻しを常時監視。共有端末の破壊的操作／PTY 自動ロック、クライアント E2EE、受信ポート不要に加え、Docker + 任意 <strong>Caddy 自動 HTTPS</strong> + 1 行 <code>yulor connect</code> で 30 秒起動。
    </td>
  </tr>
</table>

<details>
<summary>完全な機能マトリクス一覧（7 領域 · 20 項目）</summary>

<br />

| 領域 | 主な機能 | 詳細・仕組み | 対象範囲 |
|---|---|---|---|
| **資産＆アカウント統制** | **AI 契約＆Agent サーバの一元管理** | Claude Code、OpenAI Codex、Google Antigravity をネイティブ駆動。利用可能モデルの自動検出、マシン別サブスク枠、複数実行サーバの集中管理に対応 | `macOS · Linux · Win` |
| **資産＆アカウント統制** | **マルチアカウント＆細粒度 ACL** | デフォルト非公開の個別アカウント、`read` / `send` / `stop` / `approve` / `configure` による明示共有、招待プリセット、管理者別グループ表示、PIN ロック | `マルチユーザー中枢` |
| **資産＆アカウント統制** | **実測クォータ＆使用量アナリティクス** | CLI ローカル実台帳に基づく公式 5 時間枠、月間ヒートマップ、モデル・マシン別トークン集計、キャッシュヒット率を可視化（架空コスト推定なし） | `複数台集計 · アカウント別` |
| **ルール＆知識管理** | **グローバルルール・Skills・知識ベース統合** | チーム共通ルール（`AGENTS.md`）、Skills、構造化文脈、外部メモリ／知識ベース MCP を実行機側で集中維持し、メンバー全員が個別構築なしで即利用可能 | `チーム集中 · 同期` |
| **ルール＆知識管理** | **ホスト側 MCP＆メモリ強制隔離** | 共有実行機ではホスト側メモリ内プロキシがアカウント単位で MCP と外部メモリを分離（fail-closed、ホストの `.mcp.json`・グローバルスキル遮断） | `共有マシン強制` |
| **クロス CLI＆協調** | **クロス CLI 文脈リレー連携** | 単一ベンダーの壁を越え、同一タスクを Claude Code・Codex・Antigravity 間で引き継ぎ（例：設計 → 実装 → レビュー）。明示的な構造化ハンドオフ文脈を伝達 | `Claude · Codex · Agy` |
| **クロス CLI＆協調** | **主控／実行ノード分担（Hub / Worker）** | ハブ主控セッションから `spawn_worker` / `assign_task` / `await_report` / `review_report` で各実行ノードへ並列委任、隔離 Git worktree で開発・一括検収 | `複数台 · 並列実行` |
| **クロス CLI＆協調** | **セッション間高信頼通信＆ログ参照** | 永続化されたセッション間・マシン間メール配送と自動復帰、関連セッションの読み取り参照（`list_sessions` / `send_to_session` / `read_session_transcript`） | `全エンジン · 永続化` |
| **クロス CLI＆協調** | **24/7 デーモン定期ルーチン** | Cron・イベント駆動ルーチンを実行機デーモン上で継続稼働（ブラウザを閉じても実行）。CAS 重複防止、レビューキュー連携、プッシュ通知付き | `無人稼働 · 24/7` |
| **多端末継続＆端末** | **アプリ不要のマルチ端末シームレス継続** | PC・タブレット・スマホのブラウザから同じセッションを途切れず再開。ソースコードとプロセスは実行機上で常時稼働しファイル移動不要 | `PC / モバイル Web` |
| **多端末継続＆端末** | **その場でのマシン間移行** | 稼働中セッションとブランチを別のオンラインマシンへシームレス移行。5 段階の自動ワークスペース同期（push／ローカルコミット／パッチ中継）を内蔵 | `クロスホスト · OS` |
| **多端末継続＆端末** | **ライブアプリプレビュー＆視覚注釈** | 実行機のローカル開発サーバを分割表示し、E2EE 画面スナップショットと画面要素クリックによる UI 修正指示を直接エージェントへ返送 | `PC / モバイル Web` |
| **多端末継続＆端末** | **共有ネイティブ PTY ターミナル** | OAuth・2FA・SSH 等の手動操作時にブラウザから実 PTY 端末をワンクリック引き継ぎ、完了後にエージェントへ返却 | `所有マシン · Web` |
| **Web UI＆レビュー** | **構造化プラン注釈＆レビューキュー** | バージョン管理付き Markdown プランへのステップ別コメント、双方向 HTML パネル（`window.lmc.submit`）、横断レビューキュー受信箱を提供 | `フル Web UI` |
| **Web UI＆レビュー** | **2 セッション分割＆任意地点 Fork** | `Alt + クリック` で任意の 2 セッションを並列表示。任意の過去メッセージからの Fork 分岐、範囲選択の引用・サイド質問に対応 | `デスクトップ Web` |
| **Web UI＆レビュー** | **書式保持コピー・共有カード＆ Reflect** | Notion／Word／Feishu 等へ書式そのまま貼り付けできるリッチコピー、高解像度共有カード、`Cmd/Ctrl+F` 検索、Reflect 振り返りを内蔵 | `フル Web UI` |
| **Web UI＆レビュー** | **暗号化ファイル納品＆期限付き外リンク** | `publish_file` / `share_file` による永続暗号化成果物のアプリ内モーダル閲覧と、必要に応じた期限付き匿名ダウンロードリンク発行 | `E2EE · フル Web` |
| **実行境界＆保護** | **セッション実行境界監視＆ウォッチドッグ** | セッション別の権限レベル・高リスク承認、コンテキスト使用率／経過時間のリアルタイム監視、無進展検知（no-progress watchdog）、共有機の破壊的復元・PTY 自動禁止 | `全エンジン · リアルタイム` |
| **実行境界＆保護** | **ファイルチェックポイント＆ハンク戻し** | 編集ごとにファイル単位のスナップショットを自動保存。Diff 確認とハンク単位（per-hunk）の部分取消またはターン全体の安全ロールバックに対応 | `全エンジン · Git` |
| **実行境界＆保護** | **E2EE・30 秒導入＆軽量 120Hz Web** | クライアント E2EE＋発信専用リバース RPC（受信ポート不要）；GHCR Docker＋任意 Caddy 自動 HTTPS＋1 行 `yulor connect`；11 言語・4 テーマ・背景自動停止 | `100% セルフホスト` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ 他ツールとの比較

| | 生 CLI | デスクトップ AI IDE | クラウド SaaS | **Yulor（セルフホスト）** |
|---|---|---|---|---|
| **契約＆実行機管理** | 各端末で個別管理 | 端末固定席 | クラウド＋上乗せ | **AI 契約・実行機・ユーザーを一元管理（上乗せゼロ）** |
| **ルール＆知識基盤** | 各 PC で手動維持 | ローカル単体 | ベンダー雲保管 | **ルール・Skills・知識を集約管理 · ホスト強制分離** |
| **クロス CLI＆協調** | 単発タブ孤立 | 単一エンジン | 単一ベンダー | **3 CLI 連携 · 主控／ノード分担 · セッション間通信** |
| **Web UI＆多端末継続** | SSH／tmux のみ | デスクトップ限定 | Web 中心 | **直感フル Web · マルチ端末継続 · その場移行** |
| **実行境界＆安全性** | 境界監視なし | 手動監視のみ | ソースを外部送信 | **境界監視・承認 · 共有安全ロック · E2EE 社内保持** |
| **24/7 無人自動化** | 端末終了で停止 | 前面起動が必須 | 追加課金 | **24/7 デーモン定期実行 · CAS 重複防止 · 審査キュー** |

> [!NOTE]
> リポジトリ・依存環境・CLI サブスクリプションは実行マシン側に留まります。ブラウザ切替でローカルファイルやプロセスは移動せず、エンジン間引き継ぎでは構造化タスク文脈のみ受け渡します。

---

<a id="quick-start"></a>
## 🚀 クイックスタート

必要なのはセンター側の **Docker**、実行マシンの **Node.js 20+**、モダンブラウザだけです。

### 1. センターを起動

```sh
# おすすめ：対話式ガイド付き導入ウィザード（環境・ネットワーク・DB・docs/setup-wizard.html 対応）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh

# ローカル 30 秒お試し（http://localhost:4193）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# 公開ドメイン＋自動 Caddy HTTPS
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> `ghcr.io/moeaisaka/yulor:latest` を取得し MySQL 8.4 とマイグレーションを自動起動します。表示 URL を開いてブラウザから最初の管理者を作成してください（公開 HTTPS ではスクリプト出力または `docker compose logs yulor` のワンタイムトークンが必要）。

<details>
<summary>その他の方法：単体 Compose またはソースからビルド</summary>

[`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) と [`.env.example`](deploy/docker/.env.example) をコピーするか、ソースからビルド：

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

詳細は[デプロイガイド](deploy/lmc/README.md)を参照してください。

</details>

### 2. 実行マシンを接続

```sh
# macOS / Linux（Node.js 20+）
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com
```

```powershell
# Windows（PowerShell）
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

ローカル試用では `https://yulor.example.com` を `http://localhost:4193` に変更します。

> [!IMPORTANT]
> 使用する CLI エンジンは各マシンで事前にインストール・サインインしてください。**Yulor はプロバイダー契約を代替しません。**

### 3. 作業を開始

ブラウザからセッションを開始するか、ターミナルから直接起動します：

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor doctor          # Agent・エンジン・接続状態を確認
yulor connect <url>   # 再接続・センター切替
```

<sub>注：<code>npm i -g happy</code> は Yulor ではなく上流プロジェクトをインストールします。</sub>

<details>
<summary>更新、アカウント追加、オプション <code>.env</code> 変数</summary>

Docker は `docker compose pull && docker compose up -d`、ソース構成は `deploy/lmc/up.sh https://lmc.example.com` で更新。アカウント追加は `deploy/lmc/up.sh --add-account`。

| `.env` 変数 | 用途 |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | ブラウザ用正規 HTTPS URL（非標準ポート含む）。 |
| `LMC_FILE_SHARE_ORIGIN` | 外部ダウンロードリンク用の別オリジン（任意）。 |
| `LMC_TRUSTED_PROXIES` | 信頼するリバースプロキシの IP / CIDR。 |

DB・ファイルストレージ・`LMC_MASTER_KEY` をバックアップし、`LMC_MASTER_KEY` は DB と分けて保管してください。

</details>

---

<a id="how-it-works"></a>
## 🏗️ 仕組み

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="コンセプトイラスト：セルフホスト Yulor センターを介してブラウザと複数実行マシンを接続" width="100%" />
  </picture>
  <p><sub>コンセプトイラスト（ライト／ダーク両版）。下のベクター図が実際のシステム構成です。</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-architecture-dark-ja.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-architecture-light-ja.svg" />
    <img src="docs/images/i18n/yulor-architecture-light-ja.svg" alt="Yulor システム構成図：ブラウザから HTTPS/WebSocket でセルフホストセンターへ接続し、アウトバウンド Reverse RPC でデバイス Agent と連携" width="100%" />
  </picture>
</div>

- **実行マシンのインバウンドポート不要**：デバイス Agent がアウトバウンド Reverse RPC で接続するため、公開が必要なのはセンターのみ。
- **明確なレイヤー分離**：セッション履歴と暗号化ファイルはセンターに保存（マシンオフラインでも閲覧可能）、ソースコードは本機から出ません。

<details>
<summary>テキスト Mermaid 図＆インタラクティブ構成ビュー</summary>

```mermaid
flowchart TB
    users["ユーザー · 個別アカウント"] <--> browser["ブラウザワークスペース · PC / タブレット / スマホ"]
    browser <-->|HTTPS + WebSocket| centre["セルフホスト Yulor センター"]
    centre <--> storage[("セッション／タスク履歴・暗号化ファイル保存")]
    agent["実行マシン · Yulor デバイス Agent"] <-->|アウトバウンド接続 + Reverse RPC| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["プロジェクトファイル · ツール · モデルプロバイダー"]
    cli -. "任意設定ツール" .-> memory[("外部メモリサービス")]
```

ローカル閲覧用 HTML 図：[全体構成](docs/diagrams/architecture.html)、[セッション起動](docs/diagrams/spawn-session.html)、[暗号化](docs/diagrams/encryption.html)、および[バックエンド構成](docs/backend-architecture.md)・[CLI 構成](docs/cli-architecture.md)。

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ セキュリティ＆プライバシー

- **細かな権限とホスト側分離**：リソース単位の明示共有（`read` / `send` / `stop` / `approve` / `configure`）、管理者に暗黙の閲覧権限なし。共有ホストではメモリ内プロキシでアカウント別に MCP・記憶空間を分離（fail-closed）し、危険な復元・PTY 操作をロック。
- **クライアント側 E2EE**：セッション内容とファイル片を送信前に暗号化。アカウントルート鍵は `LMC_MASTER_KEY` で保護（**センター運用者は信頼境界内**）。詳細は[暗号化ドキュメント](docs/encryption.md)。
- **100% セルフホスト制御面**：Happy リレー・必須アプリ・上流音声／プッシュ／テレメトリに非依存。Yulor 権限は OS サンドボックスではありません。

<details>
<summary>互換性と既知の制限</summary>

- **ブラウザファースト**：Web が主要クライアント。iOS / Android / Tauri 配布には独自署名設定が必要。
- **実行マシンの稼働**：ブラウザを閉じても動作継続、ホストのスリープ・電源断時は一時停止。
- **外部サービスの分離**：共有 DB や外部メモリ側でもアクセス境界を設定してください。
- **互換名称**：一部内部スクリプトに `happy` が残存；`yulor gemini` は非推奨（`yulor agy` を使用）。

</details>

<a id="documentation"></a>
## 📚 ドキュメント

| トピック | ガイド |
|---|---|
| **インストール・デプロイ・更新** | [English](deploy/lmc/README.md) · [简体中文](deploy/lmc/README.zh-CN.md) |
| **プロトコル＆セッション** | [Wire protocol](docs/protocol.md) · [Session protocol](docs/session-protocol.md) |
| **暗号化と鍵管理** | [Encryption](docs/encryption.md) |
| **アーキテクチャ＆スケール** | [Backend](docs/backend-architecture.md) · [CLI](docs/cli-architecture.md) · [Multi-process](docs/multi-process.md) |
| **モデル・メール・クォータ** | [Model discovery](docs/model-discovery.md) · [Reliable mail](docs/reliable-agent-mail.md) · [No-progress](docs/engine-no-progress.md) · [Quotas](docs/account-quota.md) |
| **コントリビュート** | [Contributing](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>リポジトリ構成</summary>

| パス | 役割 |
|---|---|
| `packages/lmc-app` | Expo / React Native Web ワークスペースとクライアント暗号化。 |
| `packages/lmc-server` | Fastify + Socket.IO センター、Prisma/MySQL、ACL、ファイル API。 |
| `packages/lmc-cli` | デバイスデーモン、エンジンラッパー、ファイル納品、編成、メール。 |
| `packages/lmc-wire` | 共有プロトコル Schema とコントラクト。 |
| `deploy/docker` &amp; `deploy/lmc` | 単体 Docker Compose（Caddy HTTPS 対応）とソースデプロイスクリプト。 |
| `packages/codium` | 実験的デスクトップ統合。 |

</details>

---

<div align="center">
  <p>
    <strong>Yulor がマルチマシンやチームの AI 開発に役立ったら、ぜひ GitHub で ⭐ Star を応援してください！</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="GitHub Stars" /></a>
  </p>
  <p>
    Yulor は 2026 年 9 月に <a href="https://github.com/slopus/happy">Happy</a> からフォークし、セルフホスト型マルチエンジン・ワークスペースとして独自に進化しています。<br />
    <a href="LICENSE">MIT ライセンス</a> のもとで公開されています。
  </p>
</div>
