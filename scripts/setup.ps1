# Interactive bilingual Yulor Centre guided deployment wizard for Windows (PowerShell 5.1 / 7+).
#
# Run directly:
#   irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/scripts/setup.ps1 | iex
$ErrorActionPreference = 'Stop'

function Read-Default([string]$Prompt, [string]$Default) {
    if ($Default) {
        $ans = Read-Host "$Prompt [$Default]"
    } else {
        $ans = Read-Host "$Prompt"
    }
    if ([string]::IsNullOrWhiteSpace($ans)) { return $Default }
    return $ans.Trim()
}

function New-RandomHex([int]$Bytes) {
    $buf = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buf) } finally { $rng.Dispose() }
    return ([BitConverter]::ToString($buf) -replace '-', '').ToLowerInvariant()
}

Write-Host "`n============================================================" -ForegroundColor Cyan
Write-Host "  Yulor Self-Hosted Deployment Wizard / Yulor 傻瓜式引导部署" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  1) 简体中文 (默认)"
Write-Host "  2) English"
$langAns = Read-Default "Choose language / 请选择语言 (1/2)" "1"
$IsZh = ($langAns -ne "2" -and $langAns -notmatch '^(?i)en')
$WebLang = if ($IsZh) { 'zh-Hans' } else { 'en' }

function T([string]$Zh, [string]$En) { if ($IsZh) { return $Zh } else { return $En } }
function Say([string]$Zh, [string]$En) { Write-Host ("`n==> " + (T $Zh $En)) -ForegroundColor Cyan }
function Ok([string]$Zh, [string]$En) { Write-Host ("  [OK] " + (T $Zh $En)) -ForegroundColor Green }
function Warn([string]$Zh, [string]$En) { Write-Host ("  [!]  " + (T $Zh $En)) -ForegroundColor Yellow }

# Step 1: Preflight
Say "第 1/5 步 · 环境与依赖预检" "Step 1/5 · Environment & Dependency Preflight"
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Warn "未检测到 Docker Desktop。" "Docker Desktop is not installed."
    Write-Host "  winget install Docker.DockerDesktop" -ForegroundColor Gray
    throw (T "请先安装并启动 Docker Desktop 后再重新运行。" "Install and start Docker Desktop, then re-run this wizard.")
}
docker compose version *> $null
if ($LASTEXITCODE -ne 0) { throw (T "需要 Docker Compose v2。" "Docker Compose v2 is required.") }
docker info *> $null
if ($LASTEXITCODE -ne 0) { throw (T "Docker 引擎未启动，请先打开 Docker Desktop。" "Docker engine is not running; start Docker Desktop first.") }
Ok "Docker 与 Docker Compose v2 就绪" "Docker & Docker Compose v2 ready"

# Step 2: Directory & Network
Say "第 2/5 步 · 部署目录与网络访问方式" "Step 2/5 · Directory & Network Access"
$InstallDir = Read-Default (T "部署配置目录" "Deployment directory") ".\yulor-server"
New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
$InstallDir = (Resolve-Path $InstallDir).Path
Push-Location $InstallDir

try {
    if ($IsZh) {
        Write-Host "`n  请选择访问方式："
        Write-Host "    1) 本机快速体验（http://localhost:4193）"
        Write-Host "    2) 局域网访问（手机与局域网电脑直连）"
        Write-Host "    3) 公网域名 + 自动 Caddy HTTPS（需开放 80/443）"
        Write-Host "    4) 已有反向代理或内网穿透（Nginx / Cloudflare Tunnel / FRP / Tailscale）"
    } else {
        Write-Host "`n  Choose access mode:"
        Write-Host "    1) Local trial (http://localhost:4193)"
        Write-Host "    2) LAN access (reachable from phones & PCs on local network)"
        Write-Host "    3) Public domain + Automatic Caddy HTTPS (requires ports 80/443)"
        Write-Host "    4) Existing reverse proxy or tunnel (Nginx / Cloudflare Tunnel / FRP / Tailscale)"
    }
    $NetMode = Read-Default (T "请选择网络模式 (1-4)" "Select network mode (1-4)") "1"

    $Port = "4193"
    $BindIp = "127.0.0.1"
    $Domain = ""
    $Origin = "http://localhost:4193"
    $UseCaddy = $false
    $TrustedProxies = ""

    switch ($NetMode) {
        "2" {
            $detectedIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } |
                Select-Object -First 1 -ExpandProperty IPAddress)
            if (-not $detectedIp) { $detectedIp = "192.168.1.100" }
            $LanIp = Read-Default (T "本机局域网 IP" "LAN IP address") $detectedIp
            $Port = Read-Default (T "监听端口" "HTTP port") "4193"
            $BindIp = "0.0.0.0"
            $Origin = "http://${LanIp}:${Port}"
            $TrustedProxies = "127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16"
        }
        "3" {
            $Domain = (Read-Default (T "公网域名（如 yulor.example.com）" "Public domain (e.g. yulor.example.com)") "") -replace '^https?://', '' -replace '/.*$', ''
            if (-not $Domain) { throw (T "公网域名不能为空。" "Domain cannot be empty.") }
            $Origin = "https://$Domain"
            $UseCaddy = $true
            $TrustedProxies = "127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16"
        }
        "4" {
            $Origin = (Read-Default (T "外部访问地址（如 https://yulor.example.com）" "Canonical public URL") "https://yulor.example.com").TrimEnd('/')
            $Port = Read-Default (T "本机后端端口" "Local backend port") "4193"
            $BindIp = Read-Default (T "本机监听地址（127.0.0.1 或 0.0.0.0）" "Bind IP (127.0.0.1 or 0.0.0.0)") "127.0.0.1"
            $TrustedProxies = "127.0.0.1/32,::1/128,172.16.0.0/12,10.0.0.0/8,192.168.0.0/16"
        }
        default {
            $Port = Read-Default (T "本机端口" "Local port") "4193"
            $Origin = "http://localhost:$Port"
        }
    }

    # Step 3: Database
    Say "第 3/5 步 · 数据库配置" "Step 3/5 · Database Configuration"
    Write-Host ("  1) " + (T "一键内置 MySQL 8.4（推荐）" "Built-in Docker MySQL 8.4 (Recommended)"))
    Write-Host ("  2) " + (T "连接已有外部 MySQL 8.x" "Existing external MySQL 8.x"))
    $DbMode = Read-Default (T "请选择数据库模式 (1/2)" "Select database mode (1/2)") "1"

    $UseBundledMysql = ($DbMode -ne "2")
    $ExternalDbUrl = ""
    if (-not $UseBundledMysql) {
        $DbHost = Read-Default (T "外部 MySQL 主机" "External MySQL host") "host.docker.internal"
        $DbPort = Read-Default (T "MySQL 端口" "MySQL port") "3306"
        $DbName = Read-Default (T "数据库名" "Database name") "yulor"
        $DbUser = Read-Default (T "用户名" "Username") "yulor"
        $secPass = Read-Host (T "数据库密码" "Database password") -AsSecureString
        $bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPass)
        $DbPass = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        if ($DbHost -ne 'host.docker.internal') {
            $probe = Test-NetConnection -ComputerName $DbHost -Port ([int]$DbPort) -WarningAction SilentlyContinue
            if ($probe.TcpTestSucceeded) {
                Ok "外部 MySQL 连通检测通过 (${DbHost}:${DbPort})" "External MySQL reachable (${DbHost}:${DbPort})"
            } else {
                Warn "暂未探测通 ${DbHost}:${DbPort}，请核对防火墙与白名单。" "Could not reach ${DbHost}:${DbPort}; check firewall/grants."
            }
        }
        $ExternalDbUrl = "mysql://${DbUser}:${DbPass}@${DbHost}:${DbPort}/${DbName}"
    }

    # Step 4: Security & .env
    Say "第 4/5 步 · 账号模式与安全密钥" "Step 4/5 · Account Mode & Secrets"
    $MaAns = Read-Default (T "是否启用多账号与团队共享？(Y/n)" "Enable multi-account & team sharing? (Y/n)") "Y"
    $MultiAccount = if ($MaAns -match '^(?i)n') { "0" } else { "1" }

    $SetupToken = ""
    $EnvPath = Join-Path $InstallDir ".env"
    if (-not (Test-Path $EnvPath)) {
        $MasterKey = New-RandomHex 32
        $MysqlPass = New-RandomHex 24
        $MysqlRootPass = New-RandomHex 24
        if ($Origin -notmatch '^http://(localhost|127\.0\.0\.1):') {
            $SetupToken = New-RandomHex 16
        }
        $envLines = @(
            "# Generated by Yulor Setup Wizard",
            "YULOR_VERSION=latest",
            "LMC_MASTER_KEY=$MasterKey",
            "LMC_PUBLIC_ORIGIN=$Origin",
            "PUBLIC_URL=$Origin",
            "PORT=$Port",
            "YULOR_BIND_IP=$BindIp",
            "LMC_MULTI_ACCOUNT_ENABLED=$MultiAccount"
        )
        if ($UseBundledMysql) {
            $envLines += @(
                "MYSQL_DATABASE=lmc",
                "MYSQL_USER=lmc",
                "MYSQL_PASSWORD=$MysqlPass",
                "MYSQL_ROOT_PASSWORD=$MysqlRootPass"
            )
        } else {
            $envLines += "DATABASE_URL=$ExternalDbUrl"
        }
        if ($Domain) { $envLines += "YULOR_DOMAIN=$Domain" }
        if ($SetupToken) { $envLines += "LMC_SETUP_TOKEN=$SetupToken" }
        if ($TrustedProxies) { $envLines += "LMC_TRUSTED_PROXIES=$TrustedProxies" }
        Set-Content -Path $EnvPath -Encoding UTF8 -Value ($envLines -join "`n")
        Ok "已生成安全配置: $EnvPath" "Generated private config: $EnvPath"
    } else {
        Warn "保留已有 .env，不覆盖原有密钥。" "Keeping existing .env (secrets preserved)."
    }

    # Write docker-compose.yml
    $composeMysql = if ($UseBundledMysql) { @"
  mysql:
    image: mysql:8.4
    restart: unless-stopped
    environment:
      MYSQL_DATABASE: `${MYSQL_DATABASE:-lmc}
      MYSQL_USER: `${MYSQL_USER:-lmc}
      MYSQL_PASSWORD: `${MYSQL_PASSWORD:?Set MYSQL_PASSWORD in .env}
      MYSQL_ROOT_PASSWORD: `${MYSQL_ROOT_PASSWORD:?Set MYSQL_ROOT_PASSWORD in .env}
    command: ['--character-set-server=utf8mb4', '--collation-server=utf8mb4_bin']
    volumes:
      - mysql-data:/var/lib/mysql
    healthcheck:
      test: ['CMD-SHELL', 'mysqladmin ping -h 127.0.0.1 --silent']
      interval: 5s
      timeout: 5s
      retries: 30

"@ } else { "" }

    $yulorDbEnv = if ($UseBundledMysql) {
        "      DATABASE_URL: mysql://`${MYSQL_USER:-lmc}:`${MYSQL_PASSWORD}@mysql:3306/`${MYSQL_DATABASE:-lmc}"
    } else {
        "      # Uses DATABASE_URL from .env"
    }
    $yulorDepends = if ($UseBundledMysql) { @"
    depends_on:
      mysql:
        condition: service_healthy
"@ } else { @"
    extra_hosts:
      - 'host.docker.internal:host-gateway'
"@ }
    $mysqlVol = if ($UseBundledMysql) { "  mysql-data:`n" } else { "" }

    $compose = @"
name: yulor

services:
${composeMysql}  yulor:
    image: ghcr.io/moeaisaka/yulor:`${YULOR_VERSION:-latest}
    restart: unless-stopped
    env_file:
      - path: .env
        required: false
    environment:
${yulorDbEnv}
      LMC_BIND_HOST: 0.0.0.0
      LMC_WEB_DIR: /srv/web
      DATA_DIR: /srv/data
      PORT: `${PORT:-4193}
    ports:
      - '`${YULOR_BIND_IP:-127.0.0.1}:`${PORT:-4193}:`${PORT:-4193}'
    volumes:
      - yulor-data:/srv/data
${yulorDepends}
    healthcheck:
      test: ['CMD-SHELL', 'node -e "fetch(\"http://127.0.0.1:\" + (process.env.PORT || 4193) + \"/health\").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"']
      interval: 10s
      timeout: 5s
      retries: 12
      start_period: 25s

  caddy:
    image: caddy:2-alpine
    profiles: ['caddy']
    restart: unless-stopped
    environment:
      YULOR_DOMAIN: `${YULOR_DOMAIN:?Set YULOR_DOMAIN in .env}
    ports:
      - '80:80'
      - '443:443'
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    depends_on:
      yulor:
        condition: service_healthy

volumes:
${mysqlVol}  yulor-data:
  caddy-data:
  caddy-config:
"@
    Set-Content -Path (Join-Path $InstallDir "docker-compose.yml") -Encoding UTF8 -Value $compose

    if ($UseCaddy -and -not (Test-Path (Join-Path $InstallDir "Caddyfile"))) {
        $caddy = "{`$YULOR_DOMAIN} {`n    encode zstd gzip`n    reverse_proxy yulor:4193 {`n        header_up Host {host}`n        header_up X-Real-IP {remote_host}`n    }`n}`n"
        Set-Content -Path (Join-Path $InstallDir "Caddyfile") -Encoding UTF8 -Value $caddy
    }

    # Step 5: Start
    Say "第 5/5 步 · 拉取镜像并启动 Yulor 中心" "Step 5/5 · Pull Images & Start Yulor Centre"
    if ($UseCaddy) {
        docker compose --profile caddy pull
        docker compose --profile caddy up -d --wait
    } else {
        docker compose pull
        docker compose up -d --wait
    }
    Ok "Yulor 中心已启动并通过健康检查！" "Yulor Centre is running and healthy!"

    $SetupUrl = if ($SetupToken) { "$Origin/?setup=$SetupToken&lang=$WebLang" } else { "$Origin/?lang=$WebLang" }
    Write-Host "`n============================================================" -ForegroundColor Green
    Write-Host ("  " + (T "Yulor 中心部署完成！" "Yulor Centre is ready!")) -ForegroundColor Green
    Write-Host "============================================================`n" -ForegroundColor Green
    Write-Host ("  1) " + (T "浏览器打开初始化链接：" "Open setup link in browser:")) -ForegroundColor White
    Write-Host "     $SetupUrl`n" -ForegroundColor Cyan
    Write-Host ("  2) " + (T "在开发机（Agent 机）上运行接入命令：" "Connect your execution machine:")) -ForegroundColor White
    Write-Host "     # Windows (PowerShell):" -ForegroundColor Gray
    Write-Host "     `$env:YULOR_CONNECT=`"$Origin`"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex"
    Write-Host "     # macOS / Linux:" -ForegroundColor Gray
    Write-Host "     curl -fsSL https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.sh | sh -s -- --connect $Origin`n"
    Warn "请妥善备份 $EnvPath 中的 LMC_MASTER_KEY。" "Back up LMC_MASTER_KEY in $EnvPath separately from DB backups."
} finally {
    Pop-Location
}
