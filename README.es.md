<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/i18n/yulor-hero-dark-es.svg" />
  <source media="(prefers-color-scheme: light)" srcset="brand/i18n/yulor-hero-light-es.svg" />
  <img src="brand/i18n/yulor-hero-light-es.svg" alt="Yulor · 悠络 — Espacio de trabajo autoalojado para Claude Code, OpenAI Codex y Antigravity" width="100%" />
</picture>

<h3>Dirige Claude Code, Codex y Antigravity en todas tus máquinas — desde un solo plano de control autoalojado.</h3>

<p><strong>Cero margen sobre tu plan</strong> · <strong>Código 100 % local y E2EE</strong> · <strong>Hub/Workers multiagente</strong> · <strong>Docker en 30 s</strong></p>

<p>
  <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=flat-square&logo=github&color=0f172a&label=Stars" alt="Estrellas en GitHub" /></a>
  <a href="https://github.com/MoeAisaka/yulor/releases"><img src="https://img.shields.io/github/v/release/MoeAisaka/yulor?style=flat-square&color=2563eb&label=Release" alt="Última versión" /></a>
  <a href="https://github.com/MoeAisaka/yulor/pkgs/container/yulor"><img src="https://img.shields.io/badge/GHCR-ghcr.io%2Fmoeaisaka%2Fyulor-0d9488?style=flat-square&logo=docker&logoColor=white" alt="Imagen Docker en GHCR" /></a>
  <a href="https://github.com/MoeAisaka/yulor/actions"><img src="https://img.shields.io/github/actions/workflow/status/MoeAisaka/yulor/server.yml?branch=main&style=flat-square&label=CI" alt="Estado de CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/MoeAisaka/yulor?style=flat-square&color=475569" alt="Licencia MIT" /></a>
  <a href="#languages"><img src="https://img.shields.io/badge/Idiomas_UI-11_Idiomas-4f46e5?style=flat-square" alt="11 idiomas de interfaz" /></a>
</p>

<p>
  <a href="#quick-start"><strong>🚀 Inicio (30 s)</strong></a> ·
  <a href="#who-is-it-for">👥 Para quién</a> ·
  <a href="#highlights">✨ Destacados</a> ·
  <a href="#comparison">⚖️ Comparativa</a> ·
  <a href="#how-it-works">🏗️ Arquitectura</a> ·
  <a href="#sharing-and-privacy">🛡️ Seguridad</a> ·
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
  <a href="README.fr.md">Français</a> ·
  <a href="README.de.md">Deutsch</a> ·
  <strong>Español</strong> ·
  <a href="README.ru.md">Русский</a>
</p>

<p>
  <sub>Antes <strong>LMC / Link my Cli</strong> (<code>lmc-workspace</code>) — mismo proyecto e historial, comandos existentes compatibles (<a href="docs/branding.md">renombrado</a>).</sub>
</p>

</div>

---

Mantén tu código, repositorios y suscripciones de **Claude Code, OpenAI Codex y Antigravity** en tus propias máquinas — mientras diriges cada sesión, equipo multiagente y rutina 24/7 desde cualquier navegador o móvil.

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-ui-showcase-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-ui-showcase.png" />
    <img src="docs/images/yulor-ui-showcase.png" alt="Captura real del espacio Web de Yulor: tres máquinas en línea con Claude Code, Codex y Antigravity en la barra lateral, resumen plegado de herramientas, respuesta con código y compositor unificado de modelo, esfuerzo y permisos" width="100%" />
  </picture>
  <p><sub>Interfaz Web real de Yulor en temas claro y oscuro — barra lateral multi-máquina, sesiones de Claude Code / Codex / Antigravity, ejecución de herramientas plegada y compositor unificado de modelo, esfuerzo y permisos (datos de demostración).</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-bento-dark-es.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-bento-light-es.png" />
    <img src="docs/images/i18n/yulor-bento-light-es.png" alt="Los tres pilares de Yulor: Gobierno de flota y conocimiento, Malla multiagente multi-CLI, Continuidad multidispositivo y monitoreo de límites" width="100%" />
  </picture>
</div>

---

<a id="who-is-it-for"></a>
## 👥 Para quién es Yulor

<table>
  <tr>
    <td width="33.3%" valign="top">
      <h3>🖥️ Usuarios multimáquina</h3>
      <p><em>Todos tus equipos y motores bajo un mismo techo.</em></p>
      <ul>
        <li>Unifica Claude Code, Codex y Antigravity en Mac, Linux y Win</li>
        <li>Orquesta Workers paralelos en Git worktrees aislados</li>
        <li>Controla cuotas por máquina y migra sesiones vivas in situ</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>📱 Desarrollo remoto y móvil</h3>
      <p><em>Aléjate del escritorio sin detener el ritmo.</em></p>
      <ul>
        <li>Web completa en móvil, tableta o portátil — sin instalar apps</li>
        <li>Revisa diffs, anota planes y haz clic en la vista previa para ajustar UI</li>
        <li>Toma terminales PTY compartidos y activa rutinas 24/7</li>
      </ul>
    </td>
    <td width="33.3%" valign="top">
      <h3>🛠️ Multidispositivo y colaboración en equipo</h3>
      <p><em>Control total de tus equipos, herramientas y hosts compartidos sin límite de puestos.</em></p>
      <ul>
        <li>Cuentas multiusuario y aislamiento en hosts compartidos sin muro de licencia</li>
        <li>Marketplace de 4 roles: MCP, Skills, Workflows, contextos y secretos ciegos</li>
        <li>Túneles de red en host (FRP/Tailscale/Cloudflare), Webhooks, SSH LAN y Companion sin credenciales</li>
      </ul>
    </td>
  </tr>
</table>

> [!NOTE]
> **Edición Open-Source completa (MIT)**: Yulor se entrega **completo y sin restricciones** bajo licencia MIT, **sin muro de licencia ni límite de puestos**: incluye el Hub multi-máquina de 3 CLI (tarjetas de ejecución Living Desk consolidadas, enrutamiento por CLI/cuotas/concurrencia, autoarchivado y continuidad de rutinas), cuentas multiusuario (Admin / Coadmin / Miembro) y aislamiento en hosts compartidos, Capability Marketplace rediseñado de 4 roles (iconos Squircle de marca, barra de estado unificada y bóveda ciega de secretos), iconos SVG Lucide `1.75px`, tarjeta de tareas con anillo SVG, carga Web rápida Brotli/`immutable` sin CLS, túneles de host, Webhooks, Browser Design Mode, revisión de diffs en línea, motores CLI personalizados y SSH LAN sin contraseña con Yulor Companion opcional sin credenciales de instalación en un clic.

<br />

<!-- YULOR-V230-MILESTONE-BEGIN -->
> [!TIP]
> **Novedades en `v2.10.29` (`Agent 1.2.279`)**: **SSO OIDC / OAuth2 generico MIT puro y cierre de sesion unificado** (verificacion JWKS asimetrica sin dependencias con `node:crypto`, PKCE S256, cierre `end_session_endpoint`, preajustes `LMC_OIDC_*` y panel admin en vivo coexistiendo con contrasena y DingTalk), **Cluster autoreparable y migracion por clic derecho para miembros** (drenado automatico por fallo de salida con recuperacion de turnos atascados tras 90s, conteo preciso de concurrencia en vivo con limpieza diferida, etiquetas de afinidad de red y migracion directa de sesiones compartidas/cluster), **Yulor Companion v1.6.0 y aceleracion LAN** (pool de tuneles SSH de 15 min, arranque ligero del SO, proxy HTTP local `127.0.0.1` por lista blanca `allowedLocalPorts`, espacios predeterminados `defaultWorkspaces`, aislamiento SHA-256 multimembro y cache LAN `$DATA_DIR/assets/`), **Sondeo MCP en vivo, refresco en caliente de 3 motores y paridad CLI** (sondeo MCP seguro contra SSRF/DNS-rebinding por IP fijada, retencion MCP al reiniciar servidor, refresco de catalogo cada 5 min, Antigravity 1.5.31 ACP `/usage` y contexto, modelo dinamico `isDefault` de Codex, tareas en segundo plano de Claude 2.1.347+ y lectura de transcripciones entre hosts), mas **Vista previa HTML interactiva segura y UX pulida** (sandbox interactivo sin mismo origen, pantalla de aprobacion pendiente en 11 idiomas, cuotas sin retardo y continuidad monocroma del boton de envio).

### ✨ Demostraciones interactivas

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/dynamic-cluster-routing.webp" alt="⚡ Cluster dinamico y drenado" width="100%" /><br />
      <sub><strong>⚡ Cluster dinamico y drenado</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/workbench-stage-review.webp" alt="🧭 Stage 3 pestanas y revision" width="100%" /><br />
      <sub><strong>🧭 Stage 3 pestanas y revision</strong></sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/images/features/smart-file-delivery.webp" alt="📦 Entrega y guardado remoto" width="100%" /><br />
      <sub><strong>📦 Entrega y guardado remoto</strong></sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/images/features/quota-dashboard-motion.webp" alt="📊 Cuotas 2×2 y aprobacion rapida" width="100%" /><br />
      <sub><strong>📊 Cuotas 2×2 y aprobacion rapida</strong></sub>
    </td>
  </tr>
</table>
<!-- YULOR-V230-MILESTONE-END -->

<a id="highlights"></a>
## ✨ Lo más destacado

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🎛️ Suscripciones IA, hosts de agentes y usuarios</h3>
      Gestiona <strong>Claude Code</strong>, <strong>Codex</strong> y <strong>Antigravity</strong> en macOS, Linux y Windows con ranuras por equipo, analítica real 5 h/mensual, cuentas privadas por defecto, ACL granulares, plantillas de invitación y vista admin por cuenta.
    </td>
    <td width="50%" valign="top">
      <h3>📚 Reglas globales, Skills, contexto y conocimiento</h3>
      Mantén reglas del equipo, Skills, contexto estructurado y bases de conocimiento/memoria externas (MCP) en los hosts de ejecución — mientras un <strong>proxy de políticas en memoria</strong> aísla MCP y memoria por cuenta (ocultando <code>.mcp.json</code> y habilidades globales) en equipos compartidos.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔀 Interop multi-CLI, Hub/nodos y comunicación</h3>
      Conecta los tres CLI con contexto estructurado explícito; un Hub controlador delega en nodos paralelos con <strong>Git worktrees aislados</strong>, coordinados por correo interno persistente y <strong>rutinas demonio 24/7</strong> desatendidas.
    </td>
    <td width="50%" valign="top">
      <h3>🎨 Web UI intuitiva y espacio de revisión completo</h3>
      Sin SSH ni tmux: vista previa en vivo con <strong>pines visuales al clic</strong>, planes comentados por paso, paneles HTML bidireccionales, <strong>doble sesión dividida</strong>, fork de mensajes, copia rica y tarjetas HD, <strong>11 idiomas</strong>, 4 temas y pausa auto 120 Hz.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>📲 Continuidad multidispositivo y migración en vivo</h3>
      Retoma cualquier sesión desde PC, tableta o móvil sin instalar apps mientras código y procesos siguen corriendo en el host; toma control de un <strong>PTY nativo compartido</strong> (OAuth/2FA), comparte archivos E2EE temporales o <strong>migra sesiones en vivo entre hosts</strong>.
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Monitoreo de límites de ejecución y setup 30 s</h3>
      Vigila niveles de permiso, uso de contexto, watchdog sin progreso, checkpoints y reversión por bloque — con bloqueos en equipos compartidos, E2EE cliente, cero puertos entrantes y despliegue Docker + <strong>Caddy auto-HTTPS</strong> en 30 segundos.
    </td>
  </tr>
</table>

<details>
<summary>Matriz completa de capacidades (7 áreas · 20 funciones)</summary>

<br />

| Área | Capacidad | Detalles clave | Cobertura |
|---|---|---|---|
| **Flota y Cuentas** | **Suscripciones IA y hosts unificados** | Controladores nativos Claude Code, OpenAI Codex y Google Antigravity con descubrimiento de modelos en vivo, ranuras por máquina y gestión centralizada de servidores de agentes | `macOS · Linux · Win` |
| **Flota y Cuentas** | **Multicuenta y ACL granulares** | Cuentas privadas por defecto con compartición explícita (`read` / `send` / `stop` / `approve` / `configure`), plantillas de invitación, agrupación admin y bloqueo PIN | `Centro multiusuario` |
| **Flota y Cuentas** | **Analítica real de cuotas y uso** | Ventanas oficiales de 5 h, mapas de calor mensuales, desglose de tokens por modelo/host y tasa de caché desde registros reales del CLI (sin costes inventados) | `Multi-host · Por cuenta` |
| **Reglas y Conocimiento** | **Reglas globales, Skills y conocimiento** | Centraliza reglas (`AGENTS.md`), Skills, contexto estructurado y MCP de memoria/conocimiento en los hosts de ejecución para reutilización inmediata sin configurar cada portátil | `Equipo · Sincronizado` |
| **Reglas y Conocimiento** | **Aislamiento estricto MCP y memoria** | Proxy en memoria en el host aísla MCP y memoria externa por cuenta (fail-closed, ocultando `.mcp.json` y habilidades globales) evitando filtraciones entre usuarios | `Equipos compartidos` |
| **Multi-CLI y Agentes** | **Interoperabilidad y relevos multi-CLI** | Rompe silos de un solo proveedor: encadena Claude Code, Codex y Antigravity (plan → código → revisión) mediante contexto estructurado explícito | `Claude · Codex · Agy` |
| **Multi-CLI y Agentes** | **División controlador / nodos (Hub / Worker)** | Un Hub delega entre máquinas (`spawn_worker` / `assign_task` / `await_report` / `review_report`) hacia nodos Workers aislados en Git worktrees nativos | `Multi-host · Paralelo` |
| **Multi-CLI y Agentes** | **Correo entre sesiones y coordinación** | Mensajería persistente entre sesiones y hosts con reactivación automática y lectura controlada de sesiones hermanas (`list_sessions` / `send_to_session` / `read_session_transcript`) | `Todos · Persistente` |
| **Multi-CLI y Agentes** | **Rutinas demonio 24/7** | Tareas cron y por eventos ejecutadas en el demonio del dispositivo aun con el navegador cerrado, sin duplicados (CAS), cola de revisión y avisos | `Desatendido · 24/7` |
| **Continuidad y PTY** | **Continuidad multidispositivo sin app** | Retoma cualquier sesión activa desde escritorio, tableta o móvil sin mover archivos ni detener los procesos en ejecución del host | `Web escritorio / móvil` |
| **Continuidad y PTY** | **Migración en vivo entre hosts** | Mueve una sesión activa y su rama a otro equipo en línea sin cortes mediante sincronización automática en 5 niveles (push limpio, commit local o parche) | `Multi-host · Multi-OS` |
| **Continuidad y PTY** | **Vista previa en vivo y pines UI** | Inspecciona servidores locales en panel dividido con capturas E2EE y comentarios visuales al hacer clic en elementos enviados al agente | `Web escritorio / móvil` |
| **Continuidad y PTY** | **Terminal PTY nativo compartido** | Toma control de un PTY real desde el navegador para OAuth, 2FA, SSH o comandos manuales y devuelve el mando al agente al terminar | `Equipos propios · Web` |
| **Web UI y Revisión** | **Planes anotados, paneles y cola** | Planes Markdown versionados con comentarios en línea por paso, paneles HTML bidireccionales (`window.lmc.submit`) y cola de revisión unificada | `Web completa` |
| **Web UI y Revisión** | **Vista dividida y fork de mensajes** | `Alt + clic` para abrir dos sesiones en paralelo, bifurcar (fork) desde cualquier mensaje anterior, citas al seleccionar texto e hilos laterales | `Web escritorio` |
| **Web UI y Revisión** | **Copia rica, tarjetas HD y Reflect** | Copia en texto enriquecido en un clic (mantiene formato en Notion / Word / Feishu), tarjetas HD, búsqueda `Cmd/Ctrl+F` y resúmenes Reflect | `Web completa` |
| **Web UI y Revisión** | **Archivos cifrados y enlaces temporales** | Entregables E2EE persistentes (`publish_file` / `share_file`) con vista modal integrada y enlaces anónimos con expiración opcional | `E2EE · Web completa` |
| **Límites y Seguridad** | **Monitoreo de límites y watchdog** | Niveles de permiso y aprobaciones por sesión, telemetría en vivo de contexto/tiempo, watchdog sin progreso (no-progress) y bloqueo automático de reversiones destructivas/PTY en hosts compartidos | `Todos · En vivo` |
| **Límites y Seguridad** | **Checkpoints y reversión por bloque** | Instantáneas automáticas por archivo en cada edición, revisión de diffs y deshacer quirúrgico por bloque (per-hunk) o reversión completa de turno | `Todos · Git` |
| **Límites y Seguridad** | **E2EE, inicio 30 s y Web 120 Hz** | E2EE cliente + RPC inverso saliente (cero puertos entrantes); Docker GHCR + Caddy auto-HTTPS opcional + `yulor connect`; 11 idiomas, 4 temas y pausa auto en segundo plano | `100 % autoalojado` |

</details>

---

<a id="comparison"></a>
<a id="why-yulor"></a>
<a id="why-lmc"></a>
## ⚖️ Comparativa

| | CLI puro | IDE IA escritorio | SaaS nube | **Yulor (Autoalojado)** |
|---|---|---|---|---|
| **Planes y flota** | Dispersos por host | Licencia local | Nube + margen | **Planes CLI, hosts y cuentas unificados (cero margen)** |
| **Reglas y conocimiento** | Manual por equipo | Local único | Nube externa | **Reglas/Skills/memoria centrales · aislamiento host** |
| **Multi-CLI y agentes** | Pestañas aisladas | Un motor | Un proveedor | **Interop 3 CLI · Hub/nodos · correo entre sesiones** |
| **Web UI y continuidad** | Solo SSH / tmux | Solo escritorio | Web primero | **Web UI fácil · multidispositivo · migración en vivo** |
| **Límites y seguridad** | Sin barreras | Vigilancia manual | Código fuera | **Watchdog/aprobaciones · bloqueos · E2EE local** |
| **Automatización 24/7** | Para al salir | App abierta | Cobro extra | **Rutinas demonio 24/7 · CAS · cola de revisión** |

> [!NOTE]
> Tus repositorios, dependencias y suscripciones CLI permanecen localmente en cada equipo. Cambiar de navegador no mueve archivos ni procesos, y los relevos entre motores pasan contexto estructurado explícito.

---

<a id="quick-start"></a>
## 🚀 Inicio rápido

Requiere **Docker** (centro), **Node.js 20+** (máquinas de ejecución) y cualquier navegador moderno.

### 1. Inicia el centro

```sh
# Recomendado: asistente interactivo guiado (red, BD, pre-chequeo · ver también docs/setup-wizard.html)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.sh | sh

# Prueba local en 30 segundos (http://localhost:4193)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh

# Servidor público con Caddy HTTPS automático
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/quick-start.sh | sh -s -- --domain yulor.example.com
```

> [!TIP]
> Descarga `ghcr.io/moeaisaka/yulor:latest`, arranca MySQL 8.4 y ejecuta migraciones. Abre la URL para crear tu primer admin en el navegador (en HTTPS público usa el token único del script o `docker compose logs yulor`).

<details>
<summary>Alternativa: Compose independiente o compilación desde fuente</summary>

Copia [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) y [`.env.example`](deploy/docker/.env.example), o compila desde fuente:

```sh
git clone https://github.com/MoeAisaka/yulor.git
cd yulor
deploy/lmc/up.sh https://lmc.example.com
```

Ver [guía de despliegue](deploy/lmc/README.md).

</details>

### 2. Conecta una máquina de ejecución

```sh
# macOS / Linux (Node.js 20+)
curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect https://yulor.example.com
```

```powershell
# Windows (PowerShell)
$env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
```

Para pruebas locales sustituye `https://yulor.example.com` por `http://localhost:4193`.

> [!IMPORTANT]
> Instala e inicia sesión primero en tus motores CLI en cada equipo — **Yulor no sustituye cuentas ni suscripciones de proveedores.**

### 3. Empieza a trabajar

Abre el centro en el navegador o lanza desde el terminal:

```sh
yulor                 # Claude Code
yulor codex           # OpenAI Codex
yulor agy             # Google Antigravity
yulor doctor          # Verificar agente, motores y conexión
yulor connect <url>   # Reconectar o cambiar de centro
```

<sub>Nota: <code>npm i -g happy</code> instala el proyecto original, no Yulor.</sub>

<details>
<summary>Actualizaciones, cuentas adicionales y variables <code>.env</code></summary>

Actualiza Docker con `docker compose pull && docker compose up -d`, o fuente con `deploy/lmc/up.sh https://lmc.example.com`. Añade una cuenta local con `deploy/lmc/up.sh --add-account`.

| Variable `.env` | Función |
|---|---|
| `LMC_PUBLIC_ORIGIN` / `PUBLIC_URL` | URL HTTPS canónica (incluye puerto no estándar si aplica). |
| `LMC_FILE_SHARE_ORIGIN` | Origen separado opcional para enlaces de descarga. |
| `LMC_TRUSTED_PROXIES` | IP o CIDR de proxies inversos de confianza. |

Respalda base de datos, archivos y `LMC_MASTER_KEY` (guardada aparte de la BD).

</details>

---

<a id="how-it-works"></a>
## 🏗️ Arquitectura

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/yulor-connected-workspace-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/yulor-connected-workspace.png" />
    <img src="docs/images/yulor-connected-workspace.png" alt="Ilustración conceptual de navegadores conectados mediante un centro Yulor autoalojado a varias máquinas de ejecución" width="100%" />
  </picture>
  <p><sub>Ilustración conceptual (ediciones clara y oscura). Topología real debajo.</sub></p>
</div>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/i18n/yulor-architecture-dark-es.svg" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/i18n/yulor-architecture-light-es.svg" />
    <img src="docs/images/i18n/yulor-architecture-light-es.svg" alt="Arquitectura de Yulor: navegadores conectados por HTTPS y WebSocket al centro autoalojado que enlaza RPC inverso saliente hacia los agentes" width="100%" />
  </picture>
</div>

- **Sin puertos entrantes en los hosts.** Los agentes conectan por RPC inverso saliente — solo el centro debe ser accesible.
- **Separación limpia.** Sesiones y archivos cifrados persisten en el centro aun sin conexión del host; el código fuente nunca sale de tus máquinas.

<details>
<summary>Diagrama Mermaid en texto y vistas interactivas</summary>

```mermaid
flowchart TB
    users["Usuarios · cuentas individuales"] <--> browser["Espacio navegador · escritorio / tableta / móvil"]
    browser <-->|HTTPS + WebSocket| centre["Centro Yulor autoalojado"]
    centre <--> storage[("Historial de sesiones / tareas y almacenamiento cifrado")]
    agent["Máquinas de ejecución · Agentes Yulor"] <-->|Conexión saliente + RPC inverso| centre
    agent <--> cli["Claude Code · Codex · Antigravity"]
    cli <--> work["Archivos de proyecto · herramientas · proveedores IA"]
    cli -. "Herramientas opcionales" .-> memory[("Servicio de memoria externo")]
```

Diagramas HTML locales: [arquitectura](docs/diagrams/architecture.html), [inicio de sesión](docs/diagrams/spawn-session.html), [cifrado](docs/diagrams/encryption.html), además de [backend](docs/backend-architecture.md) y [CLI](docs/cli-architecture.md).

</details>

---

<a id="sharing-and-privacy"></a>
## 🛡️ Seguridad y privacidad

- **Permisos granulares y aislamiento en host.** Compartición explícita (`read` / `send` / `stop` / `approve` / `configure`); el admin no tiene lectura implícita de datos ajenos. En hosts compartidos, proxies en memoria aíslan MCP/memoria (fail-closed) y bloquean PTY/reversiones destructivas.
- **E2EE del lado cliente.** Sesiones y archivos se cifran antes de subirse; las claves raíz se sellan con `LMC_MASTER_KEY` (**el operador del centro está dentro del límite de confianza**). Ver [cifrado](docs/encryption.md).
- **100 % autoalojado.** Sin relay de Happy, app obligatoria, voz, push ni telemetría externa; los permisos de Yulor no son un sandbox del SO.

<details>
<summary>Compatibilidad y límites conocidos</summary>

- **Navegador primero.** Web es el cliente principal; iOS, Android y Tauri requieren tu propia firma.
- **Hosts activos.** Puedes cerrar el navegador mientras trabajan los agentes, pero suspender/apagar el host pausa la ejecución.
- **Aísla servicios externos.** Bases de datos o memorias compartidas requieren sus propios límites de acceso.
- **Nombres heredados.** Algunos scripts internos conservan `happy`; `yulor gemini` fue reemplazado por `yulor agy`.

</details>

<a id="documentation"></a>
## 📚 Documentación

| Tema | Guía |
|---|---|
| **Instalación, despliegue y actualización** | [English](deploy/lmc/README.md) · [简体中文](deploy/lmc/README.zh-CN.md) |
| **Protocolo y sesiones** | [Wire protocol](docs/protocol.md) · [Session protocol](docs/session-protocol.md) |
| **Cifrado y claves** | [Encryption](docs/encryption.md) |
| **Arquitectura y escalado** | [Backend](docs/backend-architecture.md) · [CLI](docs/cli-architecture.md) · [Multi-process](docs/multi-process.md) |
| **Modelos, correo y cuotas** | [Model discovery](docs/model-discovery.md) · [Reliable mail](docs/reliable-agent-mail.md) · [No-progress](docs/engine-no-progress.md) · [Quotas](docs/account-quota.md) |
| **Contribuir** | [Contributing](docs/CONTRIBUTING.md) · [Issues](https://github.com/MoeAisaka/yulor/issues) |

<details>
<summary>Estructura del repositorio</summary>

| Ruta | Función |
|---|---|
| `packages/lmc-app` | Workspace web Expo / React Native Web y cifrado cliente. |
| `packages/lmc-server` | Centro Fastify + Socket.IO, Prisma/MySQL, ACLs y APIs de archivos. |
| `packages/lmc-cli` | Demonio, adaptadores de motor, archivos, orquestación y correo. |
| `packages/lmc-wire` | Esquemas y contratos de protocolo compartidos. |
| `deploy/docker` y `deploy/lmc` | Docker Compose independiente (Caddy HTTPS opcional) y scripts fuente. |
| `packages/codium` | Integración de escritorio experimental. |

</details>

---

<div align="center">
  <p>
    <strong>Si Yulor mejora tu flujo de IA en equipo o multiequipo, ¡déjanos una ⭐ en GitHub!</strong><br /><br />
    <a href="https://github.com/MoeAisaka/yulor/stargazers"><img src="https://img.shields.io/github/stars/MoeAisaka/yulor?style=for-the-badge&logo=github&color=2563eb&label=Star%20Yulor" alt="Estrellas en GitHub" /></a>
  </p>
  <p>
    Yulor nació como fork de <a href="https://github.com/slopus/happy">Happy</a> en septiembre de 2026 y evoluciona de forma independiente como espacio multimotor autoalojado.<br />
    Publicado bajo <a href="LICENSE">licencia MIT</a>.
  </p>
</div>
