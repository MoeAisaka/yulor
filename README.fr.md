<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/i18n/yulor-hero-dark-fr.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/i18n/yulor-hero-light-fr.svg" />
  <img src="brand/i18n/yulor-hero-light-fr.svg" alt="Yulor · 悠络 — Espace de travail auto-hébergé pour Claude Code, OpenAI Codex et Antigravity" width="100%" />
</picture>

<h3>Pilotez Claude Code, Codex et Antigravity sur toutes vos machines — depuis un seul plan de contrôle auto-hébergé.</h3>

<p><strong>Zéro marge sur vos forfaits</strong> · <strong>Code 100 % local &amp; E2EE</strong> · <strong>Hub/Workers multi-agents</strong> · <strong>Docker en 30 s</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="Étoiles GitHub" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="Dernière version" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="Image Docker GHCR" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="Statut CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="Licence MIT" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/Langues_UI-11_Langues-4f46e5?style=flat-square" alt="11 langues d'interface" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 Démarrage (30 s)</strong></a> ·
  <a href="#who-is-it-for">👥 Pour qui</a> ·
  <a href="#highlights">✨ Points forts</a> ·
  <a href="#comparison">⚖️ Comparatif</a> ·
  <a href="#how-it-works">🏗️ Architecture</a> ·
  <a href="#sharing-and-privacy">🛡️ Sécurité</a> ·
  <a href="#documentation">📚 Docs</a>
</p>

<p id="languages">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.zh-TW.md">繁體中文（台灣）</a> ·
  <a href="README.zh-HK.md">繁體中文（香港）</a> ·
  <a href="README.zh-MO.md">繁體中文（澳門）</a> ·
  <a href="README.zh-SG.md">简体中文（新加坡）</a><br />
  <a href="README.ja.md">日本語</a> ·
  <strong>Français</strong> ·
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <a href="README.ru.md">Русский</a>
</p>

<p>
  <sub>Anciennement <strong>LMC / Link my Cli</strong> (<code>lmc-workspace</code>) — même projet et historique, commandes existantes compatibles (<a href="docs/branding.md">notes de renommage</a>).</sub>
</p>

</div>

---

Gardez votre code, vos dépôts et vos abonnements **Claude Code, OpenAI Codex et Antigravity** sur vos propres machines — tout en pilotant chaque session, équipe multi-agents et routine 24/7 depuis n'importe quel navigateur ou téléphone.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-ui-showcase-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-ui-showcase.png" />
    <img src="docs/images/yulor-ui-showcase.png" alt="Capture réelle de l'espace Web Yulor : trois machines en ligne avec Claude Code, Codex et Antigravity dans la barre latérale, étapes d'exécution repliées, réponse avec code et compositeur unifié modèle/effort/permissions" width="100%" />
  </picture>
  <p><sub>Interface Web Yulor réelle (thèmes clair et sombre) — barre latérale multi-machines, sessions Claude Code / Codex / Antigravity, exécution d'outils repliée et compositeur unifié modèle/effort/permissions (données de démo).</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-bento-dark-fr.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-bento-light-fr.png" />
    <img src="docs/images/i18n/yulor-bento-light-fr.png" alt="Les trois piliers de Yulor : Gouvernance flotte & connaissances, Maillage multi-agents multi-CLI, Continuité multi-appareils & contrôle des limites" width="100%" />
  </picture>
</div>

---

<a id="who-is-it-for"></a>
## 👥 Pour qui est fait Yulor

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h3>🖥️ Développeurs multi-machines</h3>
      <p><em>Toutes vos machines et moteurs sous un même toit.</em></p>
      <ul>
        <li>Unifiez Claude Code, Codex &amp; Antigravity sur Mac, Linux &amp; Win</li>
        <li>Pilotez des Workers parallèles dans des Git worktrees isolés</li>
        <li>Suivez les quotas par hôte et migrez une session sur place</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 Travail mobile &amp; à distance</h3>
      <p><em>Quittez votre bureau sans interrompre le flux.</em></p>
      <ul>
        <li>Interface Web complète sur mobile, tablette ou PC — sans app</li>
        <li>Relisez les diffs, annotez les plans, cliquez l'aperçu pour corriger l'UI</li>
        <li>Reprenez un terminal PTY partagé &amp; lancez des routines 24/7</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>🛠️ Multi-appareils &amp; collaboration d'équipe</h3>
      <p><em>Maîtrisez vos machines, outils et équipes sans limite de sièges.</em></p>
      <ul>
        <li>Comptes multi-utilisateurs et isolation d'hôtes partagés sans mur de licence</li>
        <li>Marketplace 4 rôles : MCP, Skills, Workflows, contextes et secrets aveugles</li>
        <li>Configuration tunnel réseau (FRP/Tailscale/Cloudflare), Webhooks, SSH LAN et Companion sans identifiants</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **Édition Open-Source complète (MIT)** : Yulor est distribué **intégralement et sans restriction** sous licence MIT, **sans mur de licence ni limite de sièges** — incluant le Hub 3-CLI multi-machines (cartes d'exécution Living Desk unifiées, routage CLI/quotas/concurrence, archivage auto et maintien actif des routines), les comptes multi-utilisateurs (Admin / Co-admin / Membre) et l'isolation d'hôtes partagés, le Capability Marketplace repensé à 4 rôles (icônes Squircle de marque, bandeau d'état unifié et coffre de secrets aveugles), les icônes SVG Lucide `1.75px`, la carte de tâches à anneau SVG, le chargement Web rapide Brotli/`immutable` zéro CLS, la configuration tunnel d'hôte, les Webhooks, le Browser Design Mode, la revue de diffs en ligne, les moteurs CLI personnalisés et le SSH LAN sans mot de passe avec Yulor Companion sans identifiants installable en un clic.

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **Nouveautes `v2.10.29` (`Agent 1.2.279`)** : **SSO OIDC / OAuth2 generique pur MIT et deconnexion unifiee** (verification JWKS asymetrique via `node:crypto` sans dependance, PKCE S256, deconnexion `end_session_endpoint`, prereglages `LMC_OIDC_*` et panneau admin a chaud, coexistant avec mot de passe et DingTalk), **Cluster auto-reparant et migration de session par clic droit** (drainage automatique en cas de panne de sortie avec reprise des tours bloques apres 90s, comptage reel de concurrence avec nettoyage differe, etiquettes reseau d'hote et migration directe des sessions partagees/cluster), **Yulor Companion v1.6.0 et acceleration LAN** (pool de tunnels SSH 15 min, demarrage OS leger, proxy HTTP local `127.0.0.1` sur liste blanche `allowedLocalPorts`, espaces par defaut `defaultWorkspaces`, isolation SHA-256 multi-membres et acceleration `$DATA_DIR/assets/`), **Sonde MCP en direct, rafraichissement a chaud 3 moteurs et alignement CLI** (sonde MCP protegee SSRF/DNS-rebinding par IP epinglee, retention MCP au redemarrage serveur, rafraichissement catalogue 5 min, Antigravity 1.5.31 ACP `/usage` et contexte, modele `isDefault` dynamique Codex, taches de fond Claude 2.1.347+ et lecture d'historique inter-hotes), plus **Apercu HTML interactif securise et UX affinee** (sandbox HTML interactive sans meme-origine, ecran d'attente d'approbation en 11 langues, deploiement de quota sans latence et retour d'envoi monochrome unifie).

### ✨ Apercu interactif

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="⚡ Cluster dynamique et bascule fluide" width="100%" /><br />
      <sub><strong>⚡ Cluster dynamique et bascule fluide</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/workbench-stage-review.webp" alt="🧭 Stage 3 onglets, revue et contexte" width="100%" /><br />
      <sub><strong>🧭 Stage 3 onglets, revue et contexte</strong></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/smart-file-delivery.webp" alt="📦 Livraison et sauvegarde distante" width="100%" /><br />
      <sub><strong>📦 Livraison et sauvegarde distante</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="📊 Quotas 2×2 et gouvernance equipe" width="100%" /><br />
      <sub><strong>📊 Quotas 2×2 et gouvernance equipe</strong></sub>
    </td>
  </tr>
</table>
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ Points forts

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ Abonnements IA, hôtes d'agents &amp; utilisateurs unifiés</h3>
      Pilotez <strong>Claude Code</strong>, <strong>Codex</strong> et <strong>Antigravity</strong> sur macOS, Linux et Windows avec créneaux par hôte, analytique réelle 5 h/mensuelle, comptes privés par défaut, ACL granulaires, modèles d'invitation et vue admin groupée.
    </td>
    <td width="50%" valign="top">
      <h3>📚 Règles globales, Skills, contexte &amp; connaissances</h3>
      Centralisez règles d'équipe, Skills, contexte structuré et mémoire/base de connaissances externe (MCP) sur vos hôtes d'exécution — tout en isolant chaque compte via un <strong>proxy mémoire côté hôte</strong> (masquant <code>.mcp.json</code> et compétences globales) sur machines partagées.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 Interop multi-CLI, Hub/nœuds &amp; communication</h3>
      Enchaînez les trois CLI avec un contexte structuré explicite ; un Hub contrôleur délègue à des nœuds d'exécution parallèles en <strong>Git worktrees isolés</strong>, coordonnés par messagerie interne persistante et <strong>routines démon 24/7</strong> autonomes.
    </td>
    <td width="50%" valign="top">
      <h3>🎨 Web UI intuitive &amp; espace de revue complet</h3>
      Sans SSH ni tmux : aperçu live avec <strong>annotations visuelles au clic</strong>, plans commentés par étape, panneaux HTML interactifs, <strong>double session côte à côte</strong>, fork de message, copie riche &amp; cartes HD, <strong>11 langues</strong>, 4 thèmes et pause auto 120 Hz.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 Continuité multi-appareils &amp; migration live</h3>
      Reprenez toute session depuis PC, tablette ou téléphone sans installer d'app pendant que code et processus tournent sur l'hôte ; reprenez un <strong>PTY natif partagé</strong> (OAuth/2FA), partagez des fichiers E2EE expirants ou <strong>migrez une session sur place</strong>.
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Contrôle des limites d'exécution &amp; setup 30 s</h3>
      Surveillez niveaux de permission, contexte, chien de garde sans progrès, checkpoints et annulation par bloc — avec verrouillages sur hôtes partagés, E2EE client, zéro port entrant et déploiement Docker + <strong>Caddy auto-HTTPS</strong> en 30 secondes.
    </td>
  </tr>
</table>

<details>
<summary>Matrice complète des capacités (7 domaines · 20 fonctionnalités)</summary>

<br />

| Domaine | Fonctionnalité | Détails clés | Portée |
|---|---|---|---|
| **Parc &amp; Comptes** | **Abonnements IA &amp; hôtes d'agents unifiés** | Pilotes natifs Claude Code, OpenAI Codex et Google Antigravity avec découverte temps réel des modèles, créneaux d'abonnement par machine et gestion centralisée des serveurs d'exécution | `macOS · Linux · Win` |
| **Parc &amp; Comptes** | **Multi-comptes &amp; ACL granulaires** | Comptes privés par défaut, partage explicite (`read` / `send` / `stop` / `approve` / `configure`), modèles d'invitation, vue admin groupée et verrou PIN | `Centre multi-utilisateurs` |
| **Parc &amp; Comptes** | **Analytique réelle des quotas** | Fenêtres glissantes officielles de 5 h, calendriers mensuels, ventilation tokens par modèle/hôte et taux de cache issus des journaux CLI réels (zéro coût fictif) | `Multi-hôtes · Par compte` |
| **Règles &amp; Connaissances** | **Règles globales, Skills &amp; bases de connaissances** | Centralisez règles (`AGENTS.md`), Skills, contexte structuré et MCP mémoire/connaissances sur les hôtes d'exécution pour une réutilisation immédiate par toute l'équipe | `Équipe · Synchronisé` |
| **Règles &amp; Connaissances** | **Isolation hôte stricte MCP &amp; mémoire** | Proxy mémoire côté hôte isolant MCP et mémoire externe par compte (fail-closed, masquant `.mcp.json` et compétences globales) sans fuite entre membres | `Hôtes partagés` |
| **Multi-CLI &amp; Agents** | **Interopérabilité &amp; relais multi-CLI** | Brisez le cloisonnement mono-fournisseur : enchaînez Claude Code, Codex et Antigravity (plan → code → revue) via un contexte structuré explicite | `Claude · Codex · Agy` |
| **Multi-CLI &amp; Agents** | **Répartition contrôleur / nœuds (Hub / Worker)** | Un Hub délègue sur plusieurs machines (`spawn_worker` / `assign_task` / `await_report` / `review_report`) à des Workers isolés en Git worktrees natifs | `Multi-hôtes · Parallèle` |
| **Multi-CLI &amp; Agents** | **Messagerie inter-sessions &amp; coordination** | Messagerie persistante entre sessions/hôtes avec réveil automatique et lecture contrôlée des sessions sœurs (`list_sessions` / `send_to_session` / `read_session_transcript`) | `Tous moteurs · Persistant` |
| **Multi-CLI &amp; Agents** | **Routines démon 24/7** | Tâches cron et événementielles exécutées dans le démon appareil même navigateur fermé, dédoublonnées par CAS, avec file de revue et alertes push | `Autonome · 24/7` |
| **Continuité &amp; Terminal** | **Continuité multi-terminaux sans app** | Reprenez toute session depuis bureau, tablette ou téléphone sans déplacer de fichiers ni interrompre les processus en cours sur l'hôte | `Web bureau / mobile` |
| **Continuité &amp; Terminal** | **Migration de session sur place** | Transférez une session active et sa branche vers un autre hôte en ligne avec synchronisation automatique en 5 niveaux (push propre, commit local ou patch) | `Multi-hôtes · Multi-OS` |
| **Continuité &amp; Terminal** | **Aperçu live &amp; annotations visuelles** | Inspectez vos serveurs de dev locaux en écran partagé avec captures E2EE et retours visuels au clic sur un élément renvoyés directement à l'agent | `Web bureau / mobile` |
| **Continuité &amp; Terminal** | **Terminal PTY natif partagé** | Prenez la main dans un vrai terminal PTY depuis le navigateur pour OAuth, 2FA, SSH ou commandes manuelles, puis rendez le contrôle à l'agent | `Hôtes propres · Web` |
| **Web UI &amp; Revue** | **Plans annotés, panneaux &amp; file de revue** | Plans Markdown versionnés avec commentaires en ligne par étape, panneaux HTML bidirectionnels (`window.lmc.submit`) et file de revue unifiée | `Interface Web complète` |
| **Web UI &amp; Revue** | **Double session &amp; fork de message** | Affichage côte à côte `Alt + clic` de deux sessions, fork depuis n'importe quel message antérieur, citation à la sélection et fil latéral | `Web bureau` |
| **Web UI &amp; Revue** | **Copie riche, cartes HD &amp; Reflect** | Copie en texte enrichi en un clic (mise en forme préservée dans Notion / Word / Feishu), cartes image HD, recherche `Cmd/Ctrl+F` et synthèses Reflect | `Interface Web complète` |
| **Web UI &amp; Revue** | **Fichiers chiffrés &amp; liens expirants** | Livrables E2EE persistants (`publish_file` / `share_file`) avec aperçu modal intégré et liens de téléchargement anonymes temporaires à la demande | `E2EE · Web complet` |
| **Limites &amp; Sécurité** | **Suivi des limites d'exécution &amp; watchdog** | Niveaux de permission et approbations par session, télémétrie contexte/durée en direct, détection d'absence de progrès et blocage automatique retours destructifs/PTY sur hôtes partagés | `Tous moteurs · En direct` |
| **Limites &amp; Sécurité** | **Checkpoints &amp; annulation par bloc** | Instantanés automatiques par fichier à chaque modification, revue de diff et annulation chirurgicale par bloc (per-hunk) ou retour complet d'un tour | `Tous moteurs · Git` |
| **Limites &amp; Sécurité** | **E2EE, démarrage 30 s &amp; Web 120 Hz** | E2EE client + RPC inverse sortant (zéro port entrant) ; Docker GHCR + Caddy auto-HTTPS optionnel + `yulor connect` ; 11 langues, 4 thèmes et pause auto en arrière-plan | `100 % auto-hébergé` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ Comparatif

| | CLI brut | IDE IA bureau | SaaS cloud | **Yulor (Auto-hébergé)** |
|---|---|---|---|---|
| **Forfaits &amp; parc** | Dispersés par hôte | Poste unique | Cloud + marge | **Forfaits CLI, hôtes &amp; comptes unifiés (zéro marge)** |
| **Règles &amp; connaissances** | Manuel par poste | Local seul | Cloud tiers | **Règles/Skills/mémoire centralisés · isolation hôte** |
| **Multi-CLI &amp; agents** | Onglets isolés | Un moteur | Un fournisseur | **Interop 3 CLI · Hub/nœuds · messagerie sessions** |
| **Web UI &amp; continuité** | SSH / tmux seul | Bureau seul | Web d'abord | **Web UI simple · multi-appareils · migration live** |
| **Limites &amp; sécurité** | Aucun garde-fou | Veille manuelle | Code externe | **Suivi limites/approbations · verrous · E2EE local** |
| **Automatisation 24/7** | Coupe à la sortie | App ouverte | Surfacturé | **Routines démon 24/7 · CAS · file de revue** |

> [!NOTE]
> Vos dépôts, dépendances et abonnements CLI restent sur vos machines d'exécution. Changer de navigateur ne déplace aucun fichier ni processus, et les passations entre moteurs transmettent un contexte structuré explicite.

---

<a id="quick-start"></a>
## 🚀 Démarrage rapide

Nécessite **Docker** (centre), **Node.js 20+** (machines d'exécution) et un navigateur moderne.

### 1. Démarrer le centre

```sh
# Recommandé : assistant interactif guidé (réseau, DB, pré-vérifications · voir aussi docs/setup-wizard.html)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh

# Essai local en 30 secondes (http://localhost:4193)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# Serveur public avec Caddy HTTPS automatique
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> Télécharge `ghcr.io/moeaisaka/yulor:latest`, démarre MySQL 8.4 et applique les migrations. Ouvrez l'URL affichée pour créer votre premier compte admin dans le navigateur (jeton unique affiché par le script ou `docker compose logs yulor` en HTTPS public).

<details>
<summary>Alternative : Compose autonome ou compilation depuis les sources</summary>

Copiez [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) et [`.env.example`](deploy/docker/.env.example), ou compilez depuis les sources :

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

Voir le [guide de déploiement](deploy/lmc/README.md).

</details>

### 2. Connecter une machine d'exécution

```sh
# macOS / Linux (Node.js 20+)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com
```

```powershell
# Windows (PowerShell)
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

Remplacez `https://yulor.example.com` par `http://localhost:4193` pour un essai local.

> [!IMPORTANT]
> Installez et connectez vos moteurs CLI sur chaque machine au préalable — **Yulor ne remplace ni vos comptes ni vos abonnements fournisseurs.**

### 3. Commencer à travailler

Ouvrez le centre dans un navigateur, ou lancez depuis le terminal :

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor doctor          # Vérifier l'agent, les moteurs et la connexion
yulor connect <url>   # Reconnecter ou changer de centre
```

<sub>Remarque : <code>npm i -g happy</code> installe le projet amont, pas Yulor.</sub>

<details>
<summary>Mises à jour, comptes supplémentaires et variables <code>.env</code></summary>

Mettez à jour Docker via `docker compose pull && docker compose up -d`, ou une installation source via `deploy/lmc/up.sh https://lmc.example.com`. Ajoutez un compte local avec `deploy/lmc/up.sh --add-account`.

| Variable `.env` | Rôle |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | URL HTTPS canonique (inclure le port non standard si présent). |
| `LMC_FILE_SHARE_ORIGIN` | Origine séparée optionnelle pour les liens de téléchargement. |
| `LMC_TRUSTED_PROXIES` | IP ou CIDR des reverse proxies de confiance. |

Sauvegardez base de données, fichiers et `LMC_MASTER_KEY` (stockée séparément de la BDD).

</details>

---

<a id="how-it-works"></a>
## 🏗️ Architecture

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="Illustration conceptuelle de navigateurs connectés via un centre Yulor auto-hébergé à plusieurs machines d'exécution" width="100%" />
  </picture>
  <p><sub>Illustration conceptuelle (versions claire et sombre). Topologie réelle ci-dessous.</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-architecture-dark-fr.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-architecture-light-fr.svg" />
    <img src="docs/images/i18n/yulor-architecture-light-fr.svg" alt="Architecture système Yulor : navigateurs connectés en HTTPS/WebSocket au centre auto-hébergé relayant un RPC inverse sortant vers les agents" width="100%" />
  </picture>
</div>

- **Aucun port entrant sur vos hôtes.** Les agents initient un RPC inverse sortant — seul le centre doit être accessible.
- **Séparation nette des couches.** Historique et fichiers chiffrés restent disponibles dans le centre hors ligne ; le code source reste toujours sur vos machines.

<details>
<summary>Diagramme Mermaid texte &amp; vues d'architecture interactives</summary>

```mermaid
flowchart TB
    users["Utilisateurs · comptes individuels"] <--> browser["Espace navigateur · bureau / tablette / mobile"]
    browser <-->|HTTPS + WebSocket| centre["Centre Yulor auto-hébergé"]
    centre <--> storage[("Sessions / tâches et stockage chiffré")]
    agent["Machines d'exécution · Agents Yulor"] <-->|Connexion sortante + RPC inverse| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["Fichiers projet · outils · fournisseurs IA"]
    cli -. "Outils configurés en option" .-> memory[("Service de mémoire externe")]
```

Schémas HTML locaux : [architecture](docs/diagrams/architecture.html), [démarrage de session](docs/diagrams/spawn-session.html), [chiffrement](docs/diagrams/encryption.html), plus [architecture centre](docs/backend-architecture.md) et [architecture CLI](docs/cli-architecture.md).

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ Sécurité & Confidentialité

- **Accès granulaire &amp; isolation côté hôte.** Partage explicite (`read` / `send` / `stop` / `approve` / `configure`) ; l'admin gère le centre sans lecture implicite du contenu utilisateur. Les hôtes partagés isolent MCP/mémoire en mémoire (fail-closed) et bloquent terminal PTY et retours destructifs.
- **E2EE côté client.** Contenu de session et fichiers chiffrés avant envoi ; clés racines protégées par `LMC_MASTER_KEY` (**l'opérateur du centre est dans le périmètre de confiance**). Voir [chiffrement](docs/encryption.md).
- **Plan de contrôle 100 % auto-hébergé.** Aucun relais Happy, app mobile obligatoire, voix, push ni télémétrie amont ; les permissions Yulor ne sont pas un bac à sable OS.

<details>
<summary>Compatibilité &amp; limites connues</summary>

- **Navigateur prioritaire.** Le Web est le client principal ; iOS, Android et Tauri nécessitent votre propre signature.
- **Machines actives.** Fermer le navigateur n'arrête pas l'agent, mais la veille/extinction de l'hôte met la tâche en pause.
- **Isoler les services externes.** Bases ou mémoires partagées exigent leurs propres contrôles d'accès.
- **Compatibilité historique.** Certains scripts gardent `happy` ; `yulor gemini` est remplacé par `yulor agy`.

</details>

<a id="documentation"></a>
## 📚 Documentation

| Sujet | Guide |
|---|---|
| **Installation, déploiement &amp; mise à jour** | [English](deploy/lmc/README.md) · [简体中文](deploy/lmc/README.zh-CN.md) |
| **Protocole &amp; sessions** | [Wire protocol](docs/protocol.md) · [Session protocol](docs/session-protocol.md) |
| **Chiffrement &amp; clés** | [Encryption](docs/encryption.md) |
| **Architecture &amp; montée en charge** | [Backend](docs/backend-architecture.md) · [CLI](docs/cli-architecture.md) · [Multi-process](docs/multi-process.md) |
| **Modèles, mail &amp; quotas** | [Model discovery](docs/model-discovery.md) · [Reliable mail](docs/reliable-agent-mail.md) · [No-progress](docs/engine-no-progress.md) · [Quotas](docs/account-quota.md) |
| **Contribuer** | [Contributing](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>Structure du dépôt</summary>

| Chemin | Rôle |
|---|---|
| `packages/lmc-app` | Espace web Expo / React Native Web et chiffrement côté client. |
| `packages/lmc-server` | Centre Fastify + Socket.IO, Prisma/MySQL, ACL et API fichiers. |
| `packages/lmc-cli` | Démon appareil, adaptateurs moteurs, livraison fichiers, orchestration et mail. |
| `packages/lmc-wire` | Schémas et contrats de protocole partagés. |
| `deploy/docker` &amp; `deploy/lmc` | Docker Compose autonome (avec Caddy HTTPS optionnel) et scripts source. |
| `packages/codium` | Intégration bureau expérimentale. |

</details>

---

<div align="center">
  <p>
    <strong>Si Yulor booste votre flux IA multi-machines ou en équipe, ajoutez une ⭐ sur GitHub !</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="Étoiles GitHub" /></a>
  </p>
  <p>
    Yulor a bifurqué de <a href="https://github.com/slopus/happy">Happy</a> en septembre 2026 et évolue indépendamment comme espace multi-moteurs auto-hébergé.<br />
    Publié sous <a href="LICENSE">licence MIT</a>.
  </p>
</div>
