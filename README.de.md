<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/i18n/yulor-hero-dark-de.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/i18n/yulor-hero-light-de.svg" />
  <img src="brand/i18n/yulor-hero-light-de.svg" alt="Yulor · 悠络 — Selbstgehosteter Workspace für Claude Code, OpenAI Codex und Antigravity" width="100%" />
</picture>

<h3>Steuern Sie Claude Code, Codex &amp; Antigravity über alle Maschinen — aus einer selbstgehosteten Schaltzentrale.</h3>

<p><strong>Null Abo-Aufschlag</strong> · <strong>Code 100 % lokal &amp; E2EE</strong> · <strong>Multi-Agent Hub/Worker</strong> · <strong>30-s-Docker-Start</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="GitHub Stars" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="Aktuelle Version" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="GHCR Docker Image" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="CI-Status" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="MIT-Lizenz" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/UI_Sprachen-11_Sprachen-4f46e5?style=flat-square" alt="11 UI-Sprachen" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 Schnellstart (30 s)</strong></a> ·
  <a href="#who-is-it-for">👥 Für wen</a> ·
  <a href="#highlights">✨ Highlights</a> ·
  <a href="#comparison">⚖️ Vergleich</a> ·
  <a href="#how-it-works">🏗️ Architektur</a> ·
  <a href="#sharing-and-privacy">🛡️ Sicherheit</a> ·
  <a href="#documentation">📚 Doku</a>
</p>

<p id="languages">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文（台灣）</a> ·
  <a href="README.zh-HK.md">繁體中文（香港）</a> ·
  <a href="README.zh-MO.md">繁體中文（澳門）</a> ·
  <a href="README.zh-SG.md">简体中文（新加坡）</a><br />
  <a href="README.ja.md">日本語</a> ·
  <a href="README.fr.md">Français</a> ·
  <strong>Deutsch</strong> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ru.md">Русский</a>
</p>

<p>
  <sub>Ehemals <strong>LMC / Link my Cli</strong> (<code>lmc-workspace</code>) — gleiches Projekt &amp; Historie, bestehende Befehle bleiben kompatibel (<a href="docs/branding.md">Umbenennung</a>).</sub>
</p>

</div>

---

Code, Repos und bestehende **Claude Code-, OpenAI Codex- und Antigravity**-Abos bleiben auf Ihren eigenen Rechnern — während Sie jede Sitzung, Multi-Agent-Teams und 24/7-Routinen von jedem Browser oder Smartphone steuern.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-ui-showcase-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-ui-showcase.png" />
    <img src="docs/images/yulor-ui-showcase.png" alt="Echter Screenshot des Yulor Web-Workspace: drei Online-Hosts mit Claude Code, Codex und Antigravity in der Seitenleiste, eingeklappte Tool-Ausführung, Code-Antwort und einheitlicher Modell-/Denkstufen-/Berechtigungs-Composer" width="100%" />
  </picture>
  <p><sub>Echte Yulor-Web-Oberfläche im Hell- &amp; Dunkelmodus — Multi-Host-Seitenleiste, Claude Code / Codex / Antigravity-Sitzungen, eingeklappte Tool-Schritte und einheitlicher Modell-/Berechtigungs-Composer (Demodaten).</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-bento-dark-de.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-bento-light-de.png" />
    <img src="docs/images/i18n/yulor-bento-light-de.png" alt="Die drei Säulen von Yulor: Flotten- & Wissens-Governance, Cross-CLI Multi-Agent-Mesh, Geräte-Kontinuität & Ausführungsgrenzen" width="100%" />
  </picture>
</div>

---

<a id="who-is-it-for"></a>
## 👥 Für wen Yulor gedacht ist

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h3>🖥️ Multi-Machine-Power-User</h3>
      <p><em>Alle Rechner und Engines unter einem Dach.</em></p>
      <ul>
        <li>Claude Code, Codex &amp; Antigravity auf Mac, Linux &amp; Win vereinen</li>
        <li>Parallele Worker in isolierten Git-Worktrees koordinieren</li>
        <li>Quoten pro Host prüfen &amp; Live-Sitzungen direkt migrieren</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 Remote- &amp; Mobile-Entwickler</h3>
      <p><em>Vom Schreibtisch weg, ohne anzuhalten.</em></p>
      <ul>
        <li>Volles Web-UI auf Handy, Tablet oder Laptop — ohne App</li>
        <li>Diffs prüfen, Pläne annotieren, Live-Vorschau für UI-Fixes klicken</li>
        <li>Geteilte PTY-Terminals übernehmen &amp; 24/7-Routinen nutzen</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>🛠️ Multi-Device &amp; Team-Kollaboration</h3>
      <p><em>Eigene Rechner, Tools &amp; geteilte Hosts ohne Sitzplatzlimit im Griff.</em></p>
      <ul>
        <li>Multi-Account- &amp; Shared-Host-Isolation ohne Lizenzschranke</li>
        <li>4-Rollen-Marketplace: MCPs, Skills, Workflows, Kontexte &amp; Blind Secrets</li>
        <li>Host-Tunnel-Setup (FRP/Tailscale/Cloudflare), Webhooks, LAN-SSH &amp; Zero-Credential-Companion</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **Vollständige Open-Source-Edition (MIT)**: Yulor erscheint **vollständig und uneingeschränkt** unter der MIT-Lizenz – **ohne Lizenzschranke und ohne Sitzplatzlimit**. Enthalten sind Multi-Host-3-CLI-Hub (konsolidierte Living-Desk-Worker-Karten, CLI-/Quota-/Concurrency-Routing, Auto-Archivierung &amp; Routine-Keep-Alive), Multi-Account- (Admin / Co-Admin / Mitglied) &amp; Shared-Host-Isolation, neu gestalteter 4-Rollen-Capability-Marketplace (Marken-Squircle-Icons, einheitliche 4-Tab-Statuszeile &amp; Blind Secrets Vault), Lucide-`1.75px`-SVG-Icons, SVG-Ring-Aufgabenkarte, schnelles Brotli/`immutable`-Zero-CLS-Web-Loading, Host-Tunnel-Setup, Webhooks, Browser Design Mode, Inline-Diff-Review, Custom-CLI-Engines sowie passwortloses LAN-SSH mit optionalem Zero-Credential Yulor Companion per Ein-Klick-Installation.

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **Neu in `v2.10.29` (`Agent 1.2.279`)**: **Generisches Pure-MIT OIDC / OAuth2 SSO &amp; einheitlicher Logout** (abhaengigkeitsfreie asymmetrische `node:crypto`-JWKS-Pruefung, PKCE S256, `end_session_endpoint`-Logout, `LMC_OIDC_*`-Vorgaben und Live-Admin-Konfiguration neben Passwort- und DingTalk-Login), **Selbstheilender Compute-Cluster &amp; Mitglieder-Session-Migration** (automatisches Egress-Failover-Draining mit 90s-Wiederherstellung haengender Zuege, exakte Live-Parallelitaetszaehlung mit automatischer Bereinigung, Cluster-Host-Netzwerk-Tags und Rechtsklick-Migration fuer Mitglieder-Sitzungen), **Yulor Companion v1.6.0 &amp; LAN-Beschleunigung** (15-Minuten-SSH-Tunnel-Pool, leichtgewichtiger OS-Autostart, Allowlist-gesicherter `127.0.0.1`-HTTP-Proxy `allowedLocalPorts`, gemerkte `defaultWorkspaces`, Multi-Member-SHA-256-Isolation &amp; `$DATA_DIR/assets/`-LAN-Cache), **Live-MCP-Konnektivitaetstest, 3-Engine-Katalog-Hot-Refresh &amp; aktuelle CLI-Paritaet** (IP-gepinnter SSRF-/DNS-Rebinding-Schutz beim MCP-Test, MCP-Erhalt bei Server-Neustarts, 5-Minuten-Katalog-Hot-Refresh, natives Antigravity 1.5.31 ACP `/usage` &amp; Kontext-Update, dynamisches Codex-`isDefault`-Modell, Claude-2.1.347+-Hintergrundtasks &amp; hostuebergreifende Transkripte), sowie **Sichere interaktive HTML-Vorschau &amp; verfeinerte UX** (Zero-Same-Origin-Sandbox mit Umschalter, 11-sprachige Warteseite fuer Genehmigungen, verzoegerungsfreie Kontingent-Animation und einheitliches monochromes Sende-Feedback).

### ✨ Interaktive Vorschau

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="⚡ Dynamischer Cluster & Drain" width="100%" /><br />
      <sub><strong>⚡ Dynamischer Cluster & Drain</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/workbench-stage-review.webp" alt="🧭 3-Tab-Stage, Review & Kontext" width="100%" /><br />
      <sub><strong>🧭 3-Tab-Stage, Review & Kontext</strong></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/smart-file-delivery.webp" alt="📦 Dateiauslieferung & Remote-Ordner" width="100%" /><br />
      <sub><strong>📦 Dateiauslieferung & Remote-Ordner</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="📊 2×2-Quotas & 1-Klick-Freigabe" width="100%" /><br />
      <sub><strong>📊 2×2-Quotas & 1-Klick-Freigabe</strong></sub>
    </td>
  </tr>
</table>
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ Highlights

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ KI-Abos, Agent-Hosts &amp; Benutzer zentral verwalten</h3>
      Steuern Sie <strong>Claude Code</strong>, <strong>Codex</strong> und <strong>Antigravity</strong> auf macOS, Linux und Windows mit Abo-Slots pro Host, echter 5-h-/Monatsanalytik, standardmäßig privaten Konten, granularen ACLs, Einladungs-Vorlagen und Admin-Ansicht pro Konto.
    </td>
    <td width="50%" valign="top">
      <h3>📚 Globale Regeln, Skills, Kontext &amp; Wissensbasis</h3>
      Pflegen Sie Team-Regeln, Skills, strukturierten Kontext und externe Speicher-/Wissens-MCPs zentral auf Ausführungs-Hosts — während ein <strong>hostseitiger In-Memory-Policy-Proxy</strong> auf geteilten Maschinen MCP und Speicher pro Konto trennt (<code>.mcp.json</code> und globale Skills verborgen).
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 Cross-CLI-Zusammenspiel, Hub/Worker &amp; Session-Mail</h3>
      Übergeben Sie strukturierten Kontext nahtlos zwischen allen drei CLIs; ein Hub-Controller delegiert an parallele Ausführungsknoten in <strong>isolierten Git-Worktrees</strong>, koordiniert über dauerhafte Session-Mail und unbeaufsichtigte <strong>24/7-Daemon-Routinen</strong>.
    </td>
    <td width="50%" valign="top">
      <h3>🎨 Intuitive Web-UI &amp; produktiver Review-Workspace</h3>
      Ohne SSH/tmux: Live-App-Vorschau mit <strong>Klick-Annotationen direkt im UI</strong>, Inline-Plankommentare, bidirektionale HTML-Panels, <strong>Dual-Split-Sessions</strong>, Nachrichten-Forks, Rich-Text-Kopie &amp; HD-Karten, <strong>11 Sprachen</strong>, 4 Themes und 120Hz-Hintergrundpause.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 Geräteübergreifende Fortsetzung &amp; Live-Migration</h3>
      Nahtlos zwischen Desktop, Tablet und Smartphone wechseln ohne App-Installation, während Code und Prozesse lokal weiterlaufen; übernehmen Sie ein <strong>geteiltes natives PTY</strong> (OAuth/2FA), teilen Sie ablaufende E2EE-Dateien oder <strong>migrieren Sie Live-Sessions direkt zwischen Hosts</strong>.
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Ausführungsgrenzen-Monitoring &amp; 30-s-Setup</h3>
      Live-Überwachung von Berechtigungsstufen, Kontextbelegung, Stillstands-Watchdog, Datei-Checkpoints und Hunk-Reverts — plus Sicherheitssperren auf geteilten Hosts, Client-E2EE, null Inbound-Ports und 30-Sekunden-Docker + optionalem <strong>Caddy Auto-HTTPS</strong>.
    </td>
  </tr>
</table>

<details>
<summary>Vollständige Funktionsmatrix (7 Bereiche · 20 Funktionen)</summary>

<br />

| Bereich | Funktion | Zentrale Details | Abdeckung |
|---|---|---|---|
| **Flotte &amp; Konten** | **KI-Abos &amp; Agent-Hosts zentral** | Erstklassige Treiber für Claude Code, OpenAI Codex und Google Antigravity mit Live-Modellerkennung, Abo-Slots pro Maschine und zentraler Verwaltung aller Ausführungsserver | `macOS · Linux · Win` |
| **Flotte &amp; Konten** | **Multi-Account &amp; granulare ACLs** | Standardmäßig private Konten, explizite Freigaben (`read` / `send` / `stop` / `approve` / `configure`), Einladungs-Vorlagen, Admin-Gruppierung und PIN-Sperre | `Multi-User-Zentrale` |
| **Flotte &amp; Konten** | **Echte Quoten- &amp; Nutzungsanalytik** | Echte 5-Stunden-Fenster, Monatskalender-Heatmaps, Token-Aufschlüsselung pro Modell/Host und Cache-Trefferquoten direkt aus CLI-Logs (keine Fantasiekosten) | `Multi-Host · Pro Konto` |
| **Regeln &amp; Wissen** | **Globale Regeln, Skills &amp; Wissensbasis** | Globale Regeln (`AGENTS.md`), Skills, strukturierter Kontext und externe Wissens-/Speicher-MCPs zentral auf Ausführungshosts — sofort für das Team nutzbar ohne Laptop-Setup | `Team zentral · Sync` |
| **Regeln &amp; Wissen** | **Hostseitige MCP- &amp; Speicher-Isolation** | Hostseitiger In-Memory-Proxy trennt MCP und externen Speicher pro Konto (fail-closed, blendet `.mcp.json` und globale Skills aus) gegen Datenabfluss | `Geteilte Hosts erzwungen` |
| **Cross-CLI &amp; Agenten** | **Cross-CLI-Interoperabilität &amp; Übergaben** | Kein Vendor-Lock-in: Aufgaben nahtlos zwischen Claude Code, Codex und Antigravity weiterreichen (z. B. Plan → Bau → Review) über expliziten Handoff-Kontext | `Claude · Codex · Agy` |
| **Cross-CLI &amp; Agenten** | **Hub / Worker-Knoten-Arbeitsteilung** | Hub-Controller delegieren hostübergreifend (`spawn_worker` / `assign_task` / `await_report` / `review_report`), während Worker in isolierten Git-Worktrees parallel liefern | `Multi-Host · Parallel` |
| **Cross-CLI &amp; Agenten** | **Session-Mail &amp; Transkript-Austausch** | Dauerhafte Nachrichten und Aufweck-Signale zwischen Sessions/Hosts samt schreibgeschütztem Transkript-Zugriff (`list_sessions` / `send_to_session` / `read_session_transcript`) | `Alle Engines · Dauerhaft` |
| **Cross-CLI &amp; Agenten** | **24/7-Daemon-Routinen** | Cron- und ereignisgesteuerte Routinen laufen im Geräte-Daemon auch bei geschlossenem Browser, CAS-dedupliziert mit Review-Queue und Push-Hinweisen | `Autonom · 24/7` |
| **Kontinuität &amp; Terminal** | **Multi-Geräte-Fortsetzung ohne App** | Laufende Sessions nahtlos auf Desktop, Tablet oder Smartphone fortsetzen, ohne Dateien zu verschieben oder laufende Host-Prozesse zu stoppen | `Desktop / Mobile Web` |
| **Kontinuität &amp; Terminal** | **Live-Migration zwischen Hosts** | Laufende Session samt Branch nahtlos auf einen anderen Online-Host verschieben — mit 5-stufigem automatischem Workspace-Sync (Push, Commit oder Patch) | `Cross-Host · Cross-OS` |
| **Kontinuität &amp; Terminal** | **Live-App-Vorschau &amp; UI-Pins** | Lokale Dev-Server im Split-Pane prüfen mit E2EE-Remote-Snapshots und Klick-Annotationen direkt auf UI-Elementen zurück an den Agenten | `Desktop / Mobile Web` |
| **Kontinuität &amp; Terminal** | **Geteiltes natives PTY-Terminal** | Im Browser per Klick ein echtes PTY für OAuth, 2FA, SSH oder manuelle Befehle übernehmen und anschließend sauber an den Agenten zurückgeben | `Eigene Hosts · Web` |
| **Web-UI &amp; Review** | **Inline-Pläne, Panels &amp; Review-Queue** | Versionierte Markdown-Pläne mit Schritt-Kommentaren, bidirektionale HTML-Panels (`window.lmc.submit`) und zentrale Review-Queue über alle Sessions | `Volle Web-UI` |
| **Web-UI &amp; Review** | **Split-Sessions &amp; Nachrichten-Fork** | Zwei beliebige Sessions per `Alt + Klick` nebeneinander öffnen, ab jedem früheren Schritt forken sowie Textauswahl zitieren und seitlich rückfragen | `Desktop Web` |
| **Web-UI &amp; Review** | **Rich-Copy, Share-Karten &amp; Reflect** | Formatierte Ein-Klick-Kopie (für Notion / Word / Feishu), HD-Share-Karten, `Cmd/Ctrl+F`-Suche in der Session und Reflect-Arbeitsrückblicke | `Volle Web-UI` |
| **Web-UI &amp; Review** | **Verschlüsselte Dateien &amp; Ablauf-Links** | Dauerhafte E2EE-Artefakte (`publish_file` / `share_file`) mit integrierter Vorschau und optionalen zeitlich begrenzten anonymen Download-Links | `E2EE · Volle Web-UI` |
| **Grenzen &amp; Schutz** | **Ausführungsgrenzen-Monitoring &amp; Watchdog** | Berechtigungsstufen und Werkzeug-Freigaben pro Session, Live-Kontext-/Laufzeit-Telemetrie, Stillstands-Watchdog (no-progress) und automatische Sperre für destruktive Reverts/PTY auf geteilten Hosts | `Alle Engines · Live` |
| **Grenzen &amp; Schutz** | **Datei-Checkpoints &amp; Hunk-Revert** | Automatische Datei-Snapshots pro Änderung mit Diff-Ansicht und präzisem Undo pro Hunk oder vollständigem Runden-Rollback | `Alle Engines · Git` |
| **Grenzen &amp; Schutz** | **E2EE, 30-s-Setup &amp; 120Hz-Web** | Client-E2EE + rein ausgehendes Reverse-RPC (null Inbound-Ports); GHCR-Docker + optionales Caddy Auto-HTTPS + `yulor connect`; 11 Sprachen, 4 Themes &amp; Hintergrund-Pause | `100 % Self-Hosted` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ Vergleich

| | Reines CLI | Desktop-KI-IDE | Cloud-SaaS | **Yulor (Self-Hosted)** |
|---|---|---|---|---|
| **Abos &amp; Flotte** | Pro Host verstreut | Einzelplatz-IDE | Cloud + Aufschlag | **CLI-Abos, Hosts &amp; Konten vereint (null Aufschlag)** |
| **Regeln &amp; Wissen** | Manuell pro Gerät | Lokal begrenzt | Anbieter-Cloud | **Zentrale Regeln/Skills/Speicher · Host-Isolation** |
| **Cross-CLI &amp; Teams** | Isolierte Tabs | Eine Engine | Ein Anbieter | **3-CLI-Interop · Hub/Worker · Session-Mail** |
| **Web-UI &amp; Kontinuität** | Nur SSH / tmux | Desktop-gebunden | Web-first | **Einfache Web-UI · Multi-Gerät · Live-Migration** |
| **Grenzen &amp; Schutz** | Keine Leitplanken | Manuelle Aufsicht | Code extern | **Grenzwert-Watchdog · Host-Sperren · lokales E2EE** |
| **24/7-Automation** | Endet bei Exit | Vordergrund-App | Zusatzkosten | **24/7-Daemon-Routinen · CAS · Review-Queue** |

> [!NOTE]
> Repos, Abhängigkeiten und CLI-Abos bleiben lokal auf den Ausführungsmaschinen. Browserwechsel verschieben weder Dateien noch Prozesse; Übergaben zwischen Engines reichen expliziten Aufgabenkontext weiter.

---

<a id="quick-start"></a>
## 🚀 Schnellstart

Benötigt **Docker** (Centre), **Node.js 20+** (Ausführungsmaschinen) und einen modernen Browser.

### 1. Centre starten

```sh
# Empfohlen: Interaktiver Setup-Assistent (Netzwerk, DB, Vorabprüfung · siehe auch docs/setup-wizard.html)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh

# Lokaler 30-Sekunden-Test (http://localhost:4193)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# Öffentlicher Server mit automatischem Caddy HTTPS
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> Lädt `ghcr.io/moeaisaka/yulor:latest`, startet MySQL 8.4 und führt Migrationen aus. Öffnen Sie die URL im Browser, um den ersten Admin anzulegen (bei öffentlichem HTTPS ist das Einmal-Token aus dem Skript oder `docker compose logs yulor` nötig).

<details>
<summary>Alternative: eigenständiges Compose oder Quellcode-Build</summary>

Kopieren Sie [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) und [`.env.example`](deploy/docker/.env.example) oder bauen Sie aus dem Quellcode:

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

Siehe [Deployment-Leitfaden](deploy/lmc/README.md).

</details>

### 2. Ausführungsmaschine verbinden

```sh
# macOS / Linux (Node.js 20+)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com
```

```powershell
# Windows (PowerShell)
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

Für lokale Tests `https://yulor.example.com` durch `http://localhost:4193` ersetzen.

> [!IMPORTANT]
> Installieren und melden Sie Ihre CLI-Engines vorab auf jedem Host an — **Yulor ersetzt keine Anbieterkonten oder Abos.**

### 3. Loslegen

Im Browser starten oder direkt im Terminal:

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor doctor          # Agent, Engines und Verbindung prüfen
yulor connect <url>   # Neu verbinden oder Centre wechseln
```

<sub>Hinweis: <code>npm i -g happy</code> installiert das Upstream-Projekt, nicht Yulor.</sub>

<details>
<summary>Updates, weitere Konten und optionale <code>.env</code>-Variablen</summary>

Docker mit `docker compose pull && docker compose up -d` aktualisieren, Quellcode-Instanzen mit `deploy/lmc/up.sh https://lmc.example.com`. Neues Konto via `deploy/lmc/up.sh --add-account`.

| `.env`-Variable | Zweck |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | Kanonische HTTPS-URL (inkl. abweichendem Port). |
| `LMC_FILE_SHARE_ORIGIN` | Optionale separate Origin für Datei-Downloadlinks. |
| `LMC_TRUSTED_PROXIES` | Vertrauenswürdige Reverse-Proxy-IPs oder CIDRs. |

Sichern Sie Datenbank, Dateispeicher und `LMC_MASTER_KEY` (getrennt vom DB-Backup).

</details>

---

<a id="how-it-works"></a>
## 🏗️ Architektur

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="Konzeptillustration: Browser-Geräte verbinden sich über ein selbstgehostetes Yulor-Centre mit mehreren Ausführungsmaschinen" width="100%" />
  </picture>
  <p><sub>Konzeptillustration (Hell- &amp; Dunkelversion). Reale Topologie unten.</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-architecture-dark-de.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-architecture-light-de.svg" />
    <img src="docs/images/i18n/yulor-architecture-light-de.svg" alt="Yulor-Systemarchitektur: Browser-Workspaces über HTTPS/WebSocket am selbstgehosteten Centre mit ausgehendem Reverse-RPC zu Device-Agents" width="100%" />
  </picture>
</div>

- **Keine eingehenden Ports auf Hosts.** Device-Agents verbinden sich ausgehend via Reverse-RPC — nur das Centre muss erreichbar sein.
- **Klare Trennung.** Sitzungsverläufe und verschlüsselte Dateien bleiben im Centre auch offline abrufbar; Quellcode verlässt nie Ihre Maschinen.

<details>
<summary>Text-Mermaid-Diagramm &amp; interaktive Architekturansichten</summary>

```mermaid
flowchart TB
    users["Nutzer · eigene Konten"] <--> browser["Browser-Workspace · Desktop / Tablet / Mobil"]
    browser <-->|HTTPS + WebSocket| centre["Selbstgehostetes Yulor-Centre"]
    centre <--> storage[("Sitzungs-/Aufgabendaten & verschlüsselter Dateispeicher")]
    agent["Ausführungsmaschinen · Yulor Device-Agents"] <-->|Ausgehende Verbindung + Reverse-RPC| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["Projektdateien · Tools · Modellanbieter"]
    cli -. "Optional konfigurierte Tools" .-> memory[("Externer Memory-Dienst")]
```

Lokale HTML-Diagramme: [Architektur](docs/diagrams/architecture.html), [Sitzungsstart](docs/diagrams/spawn-session.html), [Verschlüsselung](docs/diagrams/encryption.html), dazu [Backend](docs/backend-architecture.md) und [CLI](docs/cli-architecture.md).

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ Sicherheit & Datenschutz

- **Granulare Rechte &amp; Host-Isolation.** Explizites Teilen (`read` / `send` / `stop` / `approve` / `configure`); Admins verwalten das Centre ohne impliziten Lesezugriff. Geteilte Hosts isolieren MCP/Memory im Speicher (fail-closed) und sperren destruktive Reverts/PTY.
- **Clientseitige E2EE.** Sitzungsdaten und Dateiblöcke werden vor Upload verschlüsselt; Root-Keys schützt `LMC_MASTER_KEY` (**Centre-Betreiber liegt in der Vertrauensgrenze**). Siehe [Verschlüsselung](docs/encryption.md).
- **100 % selbstgehostet.** Kein Happy-Relay, keine Pflicht-App, keine Upstream-Sprache/Push/Telemetrie; Yulor-Rechte ersetzen keine OS-Sandbox.

<details>
<summary>Kompatibilität &amp; bekannte Grenzen</summary>

- **Browser zuerst.** Web ist der Hauptclient; native iOS-, Android- und Tauri-Builds brauchen eigene Signaturen.
- **Hosts wach halten.** Browser dürfen schließen, doch Ruhezustand/Ausschalten pausiert Live-Tasks.
- **Externe Dienste trennen.** Gemeinsame Datenbanken oder Memory-Dienste brauchen eigene Zugriffsgrenzen.
- **Historische Namen.** Einzelne Skripte nutzen noch `happy`; `yulor gemini` ist durch `yulor agy` ersetzt.

</details>

<a id="documentation"></a>
## 📚 Dokumentation

| Thema | Leitfaden |
|---|---|
| **Installation, Deployment &amp; Update** | [English](deploy/lmc/README.md) · [简体中文](deploy/lmc/README.zh-CN.md) |
| **Protokoll &amp; Sitzungen** | [Wire protocol](docs/protocol.md) · [Session protocol](docs/session-protocol.md) |
| **Verschlüsselung &amp; Schlüssel** | [Encryption](docs/encryption.md) |
| **Architektur &amp; Skalierung** | [Backend](docs/backend-architecture.md) · [CLI](docs/cli-architecture.md) · [Multi-process](docs/multi-process.md) |
| **Modelle, Mail &amp; Quoten** | [Model discovery](docs/model-discovery.md) · [Reliable mail](docs/reliable-agent-mail.md) · [No-progress](docs/engine-no-progress.md) · [Quotas](docs/account-quota.md) |
| **Mitwirken** | [Contributing](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>Repository-Struktur</summary>

| Pfad | Aufgabe |
|---|---|
| `packages/lmc-app` | Expo / React Native Web Workspace und clientseitige Verschlüsselung. |
| `packages/lmc-server` | Fastify + Socket.IO Centre, Prisma/MySQL, ACLs und Datei-APIs. |
| `packages/lmc-cli` | Geräte-Daemon, Engine-Wrapper, Dateiauslieferung, Orchestrierung und Mail. |
| `packages/lmc-wire` | Gemeinsame Protokoll-Schemas und Verträge. |
| `deploy/docker` &amp; `deploy/lmc` | Eigenständiges Docker Compose (optional Caddy HTTPS) und Quellcode-Skripte. |
| `packages/codium` | Experimentelle Desktop-Integration. |

</details>

---

<div align="center">
  <p>
    <strong>Wenn Yulor deinen Multi-Host- oder Team-KI-Workflow verbessert, lass gern einen ⭐ auf GitHub da!</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="GitHub Stars" /></a>
  </p>
  <p>
    Yulor wurde im September 2026 von <a href="https://github.com/slopus/happy">Happy</a> geforkt und entwickelt sich eigenständig als selbstgehosteter Multi-Engine-Workspace weiter.<br />
    Veröffentlicht unter der <a href="LICENSE">MIT-Lizenz</a>.
  </p>
</div>
