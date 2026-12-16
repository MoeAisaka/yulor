<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/i18n/yulor-hero-dark-ru.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/i18n/yulor-hero-light-ru.svg" />
  <img src="brand/i18n/yulor-hero-light-ru.svg" alt="Yulor · 悠络 — Автономное рабочее пространство для Claude Code, OpenAI Codex и Antigravity" width="100%" />
</picture>

<h3>Управляйте Claude Code, Codex и Antigravity на всех машинах — из единой self-hosted панели управления.</h3>

<p><strong>0% наценки к подпискам</strong> · <strong>Код 100% локально + E2EE</strong> · <strong>Мультиагентный Hub/Worker</strong> · <strong>Docker за 30 с</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="Звёзды GitHub" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="Последний релиз" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="Docker-образ GHCR" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="Статус CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="Лицензия MIT" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/Языки_UI-11_Языков-4f46e5?style=flat-square" alt="11 языков интерфейса" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 Старт (30 с)</strong></a> ·
  <a href="#who-is-it-for">👥 Для кого</a> ·
  <a href="#highlights">✨ Возможности</a> ·
  <a href="#comparison">⚖️ Сравнение</a> ·
  <a href="#how-it-works">🏗️ Архитектура</a> ·
  <a href="#sharing-and-privacy">🛡️ Безопасность</a> ·
  <a href="#documentation">📚 Доки</a>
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
  <a href="README.de.md">Deutsch</a> ·
  <a href="README.es.md">Español</a> ·
  <strong>Русский</strong>
</p>

<p>
  <sub>Ранее <strong>LMC / Link my Cli</strong> (<code>lmc-workspace</code>) — тот же проект и история, прежние команды совместимы (<a href="docs/branding.md">о переименовании</a>).</sub>
</p>

</div>

---

Код, репозитории и ваши подписки **Claude Code, OpenAI Codex и Antigravity** остаются на ваших машинах — а управлять сессиями, командами агентов и 24/7-рутинами можно из любого браузера или со смартфона.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-ui-showcase-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-ui-showcase.png" />
    <img src="docs/images/yulor-ui-showcase.png" alt="Реальный скриншот веб-интерфейса Yulor: три онлайн-машины с Claude Code, Codex и Antigravity в боковой панели, свёрнутая сводка вызовов инструментов, ответ с кодом и единая панель модели, усилий и прав" width="100%" />
  </picture>
  <p><sub>Реальный веб-интерфейс Yulor в светлой и тёмной темах — боковая панель мультихоста, сессии Claude Code / Codex / Antigravity, свёрнутые шаги инструментов и единый композер модели, усилий и прав (демо-данные).</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-bento-dark-ru.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-bento-light-ru.png" />
    <img src="docs/images/i18n/yulor-bento-light-ru.png" alt="Три опоры Yulor: Управление флотом и знаниями, Кросс-CLI сеть агентов, Бесшовная работа на всех устройствах и контроль границ" width="100%" />
  </picture>
</div>

---

<a id="who-is-it-for"></a>
## 👥 Для кого создан Yulor

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h3>🖥️ Мультимашинные разработчики</h3>
      <p><em>Все машины и движки под одной крышей.</em></p>
      <ul>
        <li>Claude Code, Codex и Antigravity на Mac, Linux и Win</li>
        <li>Параллельные воркеры в изолированных Git worktree</li>
        <li>Квоты по хостам и живая миграция сессий на месте</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 Удалённая и мобильная работа</h3>
      <p><em>Отходите от ПК без паузы в задачах.</em></p>
      <ul>
        <li>Полноценный веб на телефоне, планшете и ПК — без apps</li>
        <li>Diff, построчные правки планов, клик-правки UI в превью</li>
        <li>Перехват общего PTY-терминала и 24/7-рутины демона</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>🛠️ Парк машин и командная работа</h3>
      <p><em>Полный контроль над хостами, инструментами и общими машинами без лимита мест.</em></p>
      <ul>
        <li>Многопользовательские аккаунты и изоляция общих хостов без лицензионных стен</li>
        <li>Каталог возможностей с 4 ролями: MCP, Skills, Workflows и слепые секреты</li>
        <li>Туннели сети хоста (FRP/Tailscale/Cloudflare), Webhook-триггеры, LAN SSH и Companion без учётных данных</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **Полная открытая редакция (MIT)**: Yulor распространяется **полностью и без ограничений** под лицензией MIT — **без лицензионных ограничений и лимита мест**: многохостовый 3-CLI Hub (единые карточки выполнения Living Desk, маршрутизация по CLI/квотам/параллелизму, автоархивация и удержание плановых рутин), многопользовательские аккаунты (Админ / Соадмин / Участник) и изоляция общих хостов, обновлённый 4-ролевой Capability Marketplace (фирменные Squircle-иконки, единая строка состояния по 4 вкладкам и слепое хранилище секретов), SVG-иконки Lucide `1.75px`, карточка задач с SVG-кольцом прогресса, быстрая загрузка Web с Brotli/`immutable` и нулевым CLS, настройка туннелей хоста, Webhook-триггеры, Browser Design Mode, построчный diff-ревью, кастомные CLI-движки и беспарольный LAN SSH с опциональной установкой Yulor Companion без учётных данных в один клик.

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **Новое в `v2.10.29` (`Agent 1.2.279`)**: **Универсальный чистый MIT OIDC / OAuth2 SSO и единый выход** (асимметричная проверка JWKS на `node:crypto` без зависимостей, PKCE S256, единый выход через `end_session_endpoint`, пресеты `LMC_OIDC_*` и живая админ-панель совместно с паролем и DingTalk), **Самовосстанавливающийся кластер и миграция сессий участников** (автодренаж при сбое выхода с восстановлением зависших ходов через 90с, точный подсчет живой параллельности с отложенной очисткой, теги сетевой привязки узлов и миграция по правому клику для общих/кластерных сессий), **Yulor Companion v1.6.0 и LAN-ускорение** (15-минутный пул SSH-туннелей, легкий автозапуск ОС, локальный HTTP-прокси `127.0.0.1` по белому списку `allowedLocalPorts`, сохранение `defaultWorkspaces`, SHA-256 изоляция участников и локальный кэш `$DATA_DIR/assets/`), **Живая проверка MCP, горячее обновление каталога 3 движков и актуальные CLI** (проверка MCP с защитой от SSRF/DNS-rebinding через закрепленный IP, сохранение MCP при рестарте сервера, 5-минутное обновление каталога, нативный Antigravity 1.5.31 ACP `/usage` и контекст, динамическая модель Codex `isDefault`, фоновые задачи Claude 2.1.347+ и кросс-хостовое чтение транскриптов), а также **Безопасный интерактивный HTML-предпросмотр и полировка UX** (песочница без same-origin с переключателем, обновленный экран ожидания одобрения на 11 языках, плавные квоты без задержки и единая монохромная индикация отправки).

### ✨ Интерактивные демо

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="⚡ Динамический кластер и дренаж" width="100%" /><br />
      <sub><strong>⚡ Динамический кластер и дренаж</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/workbench-stage-review.webp" alt="🧭 Панель Stage, ревью и контекст" width="100%" /><br />
      <sub><strong>🧭 Панель Stage, ревью и контекст</strong></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/smart-file-delivery.webp" alt="📦 Доставка и удаленные папки" width="100%" /><br />
      <sub><strong>📦 Доставка и удаленные папки</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="📊 Сетка квот 2×2 и SSO" width="100%" /><br />
      <sub><strong>📊 Сетка квот 2×2 и SSO</strong></sub>
    </td>
  </tr>
</table>
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ Ключевые возможности

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ ИИ-подписки, агент-серверы и пользователи</h3>
      Управляйте <strong>Claude Code</strong>, <strong>Codex</strong> и <strong>Antigravity</strong> на macOS, Linux и Windows со слотами подписок по хостам, реальной аналитикой 5-ч/месячных квот, приватными аккаунтами, гибкими ACL, шаблонами приглашений и админ-обзором.
    </td>
    <td width="50%" valign="top">
      <h3>📚 Глобальные правила, Skills, контекст и база знаний</h3>
      Ведите командные правила, Skills, структурированный контекст и внешнюю память/базы знаний (MCP) централизованно на хостах выполнения — а на общих машинах <strong>хостовый in-memory прокси</strong> жёстко изолирует MCP и память по аккаунтам (скрывая <code>.mcp.json</code> и глобальные навыки).
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 Связка CLI, разделение Hub/узлов и связь сессий</h3>
      Передавайте структурированный контекст между всеми тремя CLI; управляющий Hub раздаёт задачи параллельным узлам выполнения в <strong>изолированных Git worktree</strong>, связывая сессии надёжной внутренней почтой и автономными <strong>24/7-рутинами демона</strong>.
    </td>
    <td width="50%" valign="top">
      <h3>🎨 Удобный Web UI и рабочее место ревью</h3>
      Без SSH и tmux: живой превью приложений с <strong>визуальными пинами по клику</strong>, комментарии к планам по шагам, интерактивные HTML-панели, <strong>двойной сплит сессий</strong>, fork с любого шага, rich-копирование и HD-карточки, <strong>11 языков</strong>, 4 темы и автопауза 120 Гц.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 Бесшовный переход между устройствами и миграция</h3>
      Продолжайте любую сессию с ПК, планшета или смартфона без установки приложений, пока код и процессы работают на хосте; подключайтесь к <strong>общему нативному PTY</strong> (OAuth/2FA), делитесь шифрованными файлами и <strong>мигрируйте активные сессии между хостами</strong>.
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Контроль границ выполнения и запуск за 30 с</h3>
      Отслеживайте режимы прав, заполнение контекста, сторожок зависаний, чекпойнты и откат по ханкам — плюс замки на общих хостах, клиентское E2EE, нулевые входящие порты и старт за 30 секунд через Docker + опциональный <strong>Caddy Auto-HTTPS</strong>.
    </td>
  </tr>
</table>

<details>
<summary>Полная матрица возможностей (7 разделов · 20 функций)</summary>

<br />

| Раздел | Возможность | Ключевые детали | Охват |
|---|---|---|---|
| **Флот и аккаунты** | **ИИ-подписки и агент-серверы** | Нативные драйверы Claude Code, OpenAI Codex и Google Antigravity с автообнаружением моделей, слотами подписок по машинам и единым управлением серверами агентов | `macOS · Linux · Win` |
| **Флот и аккаунты** | **Мультиаккаунты и гибкие ACL** | Приватные по умолчанию аккаунты, явный доступ (`read` / `send` / `stop` / `approve` / `configure`), шаблоны приглашений, админ-группировка и PIN-блокировка | `Многопольз. центр` |
| **Флот и аккаунты** | **Реальная аналитика квот и токенов** | Официальные 5-часовые окна, тепловые календари, разбивка токенов по моделям/хостам и доля кэша из реальных журналов CLI (без выдуманных цен) | `Мульти-хост · По аккаунтам` |
| **Правила и знания** | **Глобальные правила, Skills и база знаний** | Централизованное ведение правил (`AGENTS.md`), Skills, структурированного контекста и MCP памяти/знаний на хостах выполнения — готово для команды без ручной настройки ноутбуков | `Командно · Синхронно` |
| **Правила и знания** | **Жёсткая изоляция MCP и памяти на хосте** | Хостовый in-memory прокси изолирует MCP и внешнюю память по аккаунтам (fail-closed, скрывая `.mcp.json` и глобальные навыки), исключая утечки между пользователями | `Общие хосты` |
| **Кросс-CLI и агенты** | **Меж-CLI эстафета контекста** | Без привязки к одному провайдеру: задачи проходят через Claude Code, Codex и Antigravity (план → код → ревью) с явной передачей структурированного контекста | `Claude · Codex · Agy` |
| **Кросс-CLI и агенты** | **Разделение Hub / узлы выполнения** | Управляющий Hub делегирует задачи между машинами (`spawn_worker` / `assign_task` / `await_report` / `review_report`) воркерам в изолированных Git worktree | `Мульти-хост · Параллельно` |
| **Кросс-CLI и агенты** | **Связь между сессиями и логи** | Надёжная доставка сообщений между сессиями и хостами с пробуждением и безопасным чтением смежных логов (`list_sessions` / `send_to_session` / `read_session_transcript`) | `Все движки · Надёжно` |
| **Кросс-CLI и агенты** | **24/7-рутины демона** | Cron- и событийные задачи работают в демоне устройства даже при закрытом браузере с CAS-защитой от дублей, очередью ревью и уведомлениями | `Автономно · 24/7` |
| **Мультиустройства и PTY** | **Бесшовное продолжение с любых экранов** | Подключайтесь к живой сессии с ПК, планшета или смартфона без переноса файлов и остановки процессов на хосте | `Десктоп / Моб. Web` |
| **Мультиустройства и PTY** | **Живая миграция между хостами** | Перенос активной сессии и ветки на другую онлайн-машину без перезапуска с 5-уровневой автосинхронизацией репозитория (push, локальный коммит или патч) | `Кросс-хост · Кросс-ОС` |
| **Мультиустройства и PTY** | **Живой превью и визуальные пины** | Просмотр локального dev-сервера в сплит-панели с E2EE-снимками и правками UI по клику на элемент прямо в чат агента | `Десктоп / Моб. Web` |
| **Мультиустройства и PTY** | **Общий нативный PTY-терминал** | В один клик перехватите настоящий интерактивный PTY в браузере для OAuth, 2FA, SSH или ручных команд, затем верните управление агенту | `Свои хосты · Web` |
| **Web UI и ревью** | **Планы, панели и очередь ревью** | Версионируемые Markdown-планы с комментариями по шагам, двусторонние HTML-панели (`window.lmc.submit`) и единая очередь ревью | `Полный Web UI` |
| **Web UI и ревью** | **Сплит-сессии и fork сообщений** | `Alt + клик` для двух сессий рядом, ветвление (fork) с любого прошлого сообщения, цитирование выделением и боковые уточнения | `Десктоп Web` |
| **Web UI и ревью** | **Rich-копирование, карточки и Reflect** | Копирование с сохранением форматирования (Notion / Word / Feishu), HD-карточки, поиск `Cmd/Ctrl+F` по сессии и сводки Reflect | `Полный Web UI` |
| **Web UI и ревью** | **Шифрованные файлы и временные ссылки** | Постоянные E2EE-артефакты (`publish_file` / `share_file`) с предпросмотром во всплывающем окне и опциональными анонимными ссылками со сроком действия | `E2EE · Полный Web` |
| **Границы и защита** | **Контроль границ сессии и сторожок** | Уровни прав и подтверждения опасных действий по сессиям, телеметрия контекста/времени, детектор отсутствия прогресса (no-progress) и автоблокировка опасных откатов/PTY на общих хостах | `Все движки · Онлайн` |
| **Границы и защита** | **Чекпойнты и откат по ханкам** | Автоматические снимки файлов на каждую правку, diff-ревью и точечный откат отдельного блока (per-hunk) или всего хода | `Все движки · Git` |
| **Границы и защита** | **E2EE, старт за 30 с и 120 Гц Web** | Клиентское E2EE + только исходящий обратный RPC (без входящих портов); Docker GHCR + Caddy Auto-HTTPS + `yulor connect`; 11 языков, 4 темы и автопауза в фоне | `100% Self-Hosted` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ Сравнение

| | Голый CLI | Десктоп AI IDE | Облачный SaaS | **Yulor (Self-Hosted)** |
|---|---|---|---|---|
| **Подписки и хосты** | Разрознены по хостам | Один ПК | Облако + наценка | **Подписки CLI, хосты и аккаунты вместе (0% наценки)** |
| **Правила и знания** | Вручную на ПК | Локально | Облако вендора | **Единые правила/Skills/память · изоляция на хосте** |
| **Кросс-CLI и агенты** | Отдельные вкладки | Один движок | Один провайдер | **Связка 3 CLI · Hub/узлы · почта между сессиями** |
| **Web UI и устройства** | Только SSH / tmux | Только ПК | Web-first | **Удобный Web UI · все экраны · живая миграция** |
| **Границы и защита** | Без ограничений | Ручной присмотр | Код вовне | **Контроль границ/сторожок · замки · локальное E2EE** |
| **Автоматизация 24/7** | Гаснет при выходе | Активное окно | Доплата | **24/7-рутины демона · CAS · очередь ревью** |

> [!NOTE]
> Репозитории, зависимости и CLI-подписки остаются локально на машинах исполнения. Смена браузера не переносит файлы и процессы, а передача задач между движками использует явный структурированный контекст.

---

<a id="quick-start"></a>
## 🚀 Быстрый старт

Нужны только **Docker** (центр), **Node.js 20+** (машины исполнения) и современный браузер.

### 1. Запустите центр

```sh
# Рекомендуется: интерактивный пошаговый мастер (сеть, БД, проверки · см. также docs/setup-wizard.html)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh

# Локальный тест за 30 секунд (http://localhost:4193)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# Публичный сервер с авто-HTTPS через Caddy
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> Загружает `ghcr.io/moeaisaka/yulor:latest`, запускает MySQL 8.4 и миграции. Откройте URL и создайте первого администратора прямо в браузере (для публичного HTTPS требуется одноразовый токен из вывода скрипта или `docker compose logs yulor`).

<details>
<summary>Альтернатива: отдельный Compose или сборка из исходников</summary>

Скопируйте [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) и [`.env.example`](deploy/docker/.env.example) или соберите из исходников:

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

См. [руководство по развёртыванию](deploy/lmc/README.md).

</details>

### 2. Подключите машину исполнения

```sh
# macOS / Linux (Node.js 20+)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com
```

```powershell
# Windows (PowerShell)
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

Для локальной пробы замените `https://yulor.example.com` на `http://localhost:4193`.

> [!IMPORTANT]
> Установите и авторизуйте нужные CLI-движки на каждом хосте заранее — **Yulor не заменяет аккаунты и подписки провайдеров.**

### 3. Начинайте работу

Откройте центр в браузере или запустите из терминала:

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor doctor          # Проверка агента, движков и связи
yulor connect <url>   # Переподключение или смена центра
```

<sub>Примечание: <code>npm i -g happy</code> устанавливает оригинальный проект, а не Yulor.</sub>

<details>
<summary>Обновления, доп. аккаунты и переменные <code>.env</code></summary>

Docker: `docker compose pull && docker compose up -d`; сборка из исходников: `deploy/lmc/up.sh https://lmc.example.com`. Новый аккаунт: `deploy/lmc/up.sh --add-account`.

| Переменная `.env` | Назначение |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | Канонический HTTPS-адрес (включая нестандартный порт). |
| `LMC_FILE_SHARE_ORIGIN` | Отдельный домен для внешних ссылок на файлы (опц.). |
| `LMC_TRUSTED_PROXIES` | Доверенные IP/CIDR reverse proxy. |

Делайте бэкап БД, файлов и `LMC_MASTER_KEY` (отдельно от дампов БД).

</details>

---

<a id="how-it-works"></a>
## 🏗️ Архитектура

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="Концептуальная иллюстрация подключения браузеров через self-hosted центр Yulor к нескольким машинам исполнения" width="100%" />
  </picture>
  <p><sub>Концептуальная иллюстрация (светлая и тёмная версии). Реальная топология ниже.</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-architecture-dark-ru.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-architecture-light-ru.svg" />
    <img src="docs/images/i18n/yulor-architecture-light-ru.svg" alt="Архитектура Yulor: браузеры подключаются по HTTPS/WebSocket к центру, который связывается с агентами через исходящий reverse RPC" width="100%" />
  </picture>
</div>

- **Ноль входящих портов на хостах.** Агенты подключаются по исходящему reverse RPC — доступным должен быть только центр.
- **Чёткое разделение.** История и шифрованные файлы хранятся в центре и доступны офлайн; исходный код не покидает ваши машины.

<details>
<summary>Текстовая диаграмма Mermaid и интерактивные схемы</summary>

```mermaid
flowchart TB
    users["Пользователи · личные аккаунты"] <--> browser["Браузер · ПК / планшет / телефон"]
    browser <-->|HTTPS + WebSocket| centre["Self-hosted центр Yulor"]
    centre <--> storage[("История сессий / задач и шифрованные файлы")]
    agent["Машины исполнения · агенты Yulor"] <-->|Исходящее соединение + reverse RPC| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["Файлы проектов · инструменты · модели"]
    cli -. "Опциональные инструменты" .-> memory[("Внешний сервис памяти")]
```

Локальные HTML-схемы: [архитектура](docs/diagrams/architecture.html), [запуск сессии](docs/diagrams/spawn-session.html), [шифрование](docs/diagrams/encryption.html), а также [бэкенд](docs/backend-architecture.md) и [CLI](docs/cli-architecture.md).

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ Безопасность и приватность

- **Доступ по ресурсам и изоляция хоста.** Явный доступ (`read` / `send` / `stop` / `approve` / `configure`); админ не читает чужой контент по умолчанию. На общих хостах прокси в памяти изолируют MCP/память (fail-closed) и блокируют опасные откаты/PTY.
- **Клиентское E2EE.** Сессии и файлы шифруются до отправки; корневые ключи защищены `LMC_MASTER_KEY` (**оператор центра внутри границы доверия**). См. [шифрование](docs/encryption.md).
- **100 % self-hosted.** Без релея Happy, обязательного приложения, голоса, push и телеметрии апстрима; права Yulor не заменяют песочницу ОС.

<details>
<summary>Совместимость и ограничения</summary>

- **Браузер в приоритете.** Веб — основной клиент; нативные iOS / Android / Tauri требуют вашей подписи.
- **Доступность хостов.** Закрытие браузера не останавливает агента, но сон/выключение хоста ставит задачу на паузу.
- **Изоляция внешних сервисов.** Общие БД и память требуют собственных границ доступа.
- **Наследие.** Часть внутренних скриптов хранит `happy`; вместо `yulor gemini` используйте `yulor agy`.

</details>

<a id="documentation"></a>
## 📚 Документация

| Раздел | Руководство |
|---|---|
| **Установка, деплой и обновление** | [English](deploy/lmc/README.md) · [简体中文](deploy/lmc/README.zh-CN.md) |
| **Протокол и сессии** | [Wire protocol](docs/protocol.md) · [Session protocol](docs/session-protocol.md) |
| **Шифрование и ключи** | [Encryption](docs/encryption.md) |
| **Архитектура и масштаб** | [Backend](docs/backend-architecture.md) · [CLI](docs/cli-architecture.md) · [Multi-process](docs/multi-process.md) |
| **Модели, почта и квоты** | [Model discovery](docs/model-discovery.md) · [Reliable mail](docs/reliable-agent-mail.md) · [No-progress](docs/engine-no-progress.md) · [Quotas](docs/account-quota.md) |
| **Участие** | [Contributing](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>Структура репозитория</summary>

| Путь | Назначение |
|---|---|
| `packages/lmc-app` | Веб-приложение Expo / React Native Web и клиентское шифрование. |
| `packages/lmc-server` | Центр Fastify + Socket.IO, Prisma/MySQL, ACL и файловые API. |
| `packages/lmc-cli` | Демон, обёртки движков, файлы, оркестрация и почта. |
| `packages/lmc-wire` | Общие схемы и контракты протокола. |
| `deploy/docker` и `deploy/lmc` | Автономный Docker Compose (опц. Caddy HTTPS) и скрипты сборки. |
| `packages/codium` | Экспериментальная интеграция с десктопом. |

</details>

---

<div align="center">
  <p>
    <strong>Если Yulor ускоряет вашу работу с ИИ-агентами на нескольких машинах или в команде — поставьте ⭐ на GitHub!</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="Звёзды GitHub" /></a>
  </p>
  <p>
    Yulor ответвился от <a href="https://github.com/slopus/happy">Happy</a> в сентябре 2026 года и независимо развивается как self-hosted мультидвижковое рабочее пространство.<br />
    Распространяется под <a href="LICENSE">лицензией MIT</a>.
  </p>
</div>
