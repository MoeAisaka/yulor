# One-line Yulor CLI installer for Windows (PowerShell 5.1 / 7+).
#
# Install only:
#   irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
#
# Install and connect immediately:
#   $env:YULOR_CONNECT="https://yulor.example.com"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
#
# Install and launch interactive guided setup (pair + CLI check + boot autostart):
#   $env:YULOR_SETUP="1"; irm https://raw.githubusercontent.com/MoeAisaka/yulor/main/install.ps1 | iex
$ErrorActionPreference = 'Stop'

$Repo = if ($env:YULOR_REPO) { $env:YULOR_REPO } else { 'MoeAisaka/yulor' }
$Version = if ($env:YULOR_CLI_VERSION) { $env:YULOR_CLI_VERSION } else { 'latest' }
$ConnectUrl = $env:YULOR_CONNECT
$RunSetup = ($env:YULOR_SETUP -eq '1' -or $env:YULOR_SETUP -eq 'true')
$InstallRoot = if ($env:YULOR_CLI_DIR) { $env:YULOR_CLI_DIR } else { Join-Path $HOME '.yulor\cli' }
$BinDir = if ($env:YULOR_BIN_DIR) { $env:YULOR_BIN_DIR } else { Join-Path $HOME '.local\bin' }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "Windows Node.js LTS install hint: winget install OpenJS.NodeJS.LTS" -ForegroundColor Yellow
    throw 'Node.js 20+ is required. Install from https://nodejs.org/ (or via winget) and re-run.'
}
$nodeMajor = [int]((node -p 'process.versions.node.split(".")[0]').Trim())
if ($nodeMajor -lt 20) {
    throw "Node.js 20+ is required (found $(node -v))."
}

$BaseUrl = if ($Version -eq 'latest') {
    "https://github.com/$Repo/releases/latest/download"
} else {
    "https://github.com/$Repo/releases/download/$Version"
}

$TmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("yulor-install-" + [System.Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $TmpDir -Force | Out-Null

try {
    $TarPath = Join-Path $TmpDir 'yulor-cli.tar.gz'
    $SumsPath = Join-Path $TmpDir 'SHA256SUMS.txt'

    Write-Host "`n==> Downloading Yulor CLI ($Version) from $Repo" -ForegroundColor Cyan
    Invoke-WebRequest -Uri "$BaseUrl/yulor-cli.tar.gz" -OutFile $TarPath -UseBasicParsing

    try {
        Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath -UseBasicParsing
        $expectedLine = Get-Content $SumsPath | Where-Object { $_ -match '\s+yulor-cli\.tar\.gz$' } | Select-Object -First 1
        if ($expectedLine) {
            $expected = ($expectedLine -split '\s+')[0].ToLowerInvariant()
            $actual = (Get-FileHash -Path $TarPath -Algorithm SHA256).Hash.ToLowerInvariant()
            if ($expected -ne $actual) {
                throw "SHA-256 checksum mismatch! Expected $expected, got $actual"
            }
            Write-Host "Verified SHA-256: $actual" -ForegroundColor Gray
        }
    } catch {
        if ($_.Exception.Message -like 'SHA-256 checksum mismatch*') { throw }
    }

    Write-Host "`n==> Installing to $InstallRoot" -ForegroundColor Cyan
    New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
    New-Item -ItemType Directory -Path $BinDir -Force | Out-Null

    $Staging = Join-Path $InstallRoot 'staging'
    if (Test-Path $Staging) { Remove-Item -Recurse -Force $Staging }
    New-Item -ItemType Directory -Path $Staging -Force | Out-Null
    tar -xzf $TarPath -C $Staging

    $Extracted = Join-Path $Staging 'package'
    Write-Host 'Installing runtime dependencies for Windows...' -ForegroundColor Gray
    Push-Location $Extracted
    try {
        npm install --omit=dev --no-audit --no-fund --loglevel=error
        if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }

    $Current = Join-Path $InstallRoot 'current'
    if (Test-Path $Current) { Remove-Item -Recurse -Force $Current }
    Move-Item -Path $Extracted -Destination $Current
    Remove-Item -Recurse -Force $Staging

    $YulorCmd = Join-Path $BinDir 'yulor.cmd'
    $LmcCmd = Join-Path $BinDir 'lmc.cmd'
    Set-Content -Path $YulorCmd -Encoding ASCII -Value "@echo off`r`nnode `"$Current\bin\yulor.mjs`" %*"
    Set-Content -Path $LmcCmd -Encoding ASCII -Value "@echo off`r`nnode `"$Current\bin\happy.mjs`" %*"

    # Ensure BinDir is in User PATH
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (-not $userPath) { $userPath = '' }
    $entries = $userPath -split ';' | Where-Object { $_ -ne '' }
    if ($entries -notcontains $BinDir) {
        $newPath = if ($userPath) { "$BinDir;$userPath" } else { $BinDir }
        [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
        Write-Host "Added $BinDir to your User PATH (restart terminal for new shells)." -ForegroundColor Yellow
    }
    if (($env:Path -split ';') -notcontains $BinDir) {
        $env:Path = "$BinDir;$env:Path"
    }

    $ver = (& $YulorCmd --version 2>$null | Select-Object -First 1)
    Write-Host "`n==> Yulor CLI ready ($ver)" -ForegroundColor Green

    if ($RunSetup) {
        Write-Host "`n==> Launching interactive Yulor setup wizard" -ForegroundColor Cyan
        if ($ConnectUrl) {
            & $YulorCmd setup --server $ConnectUrl
        } else {
            & $YulorCmd setup
        }
    } elseif ($ConnectUrl) {
        Write-Host "`n==> Connecting to $ConnectUrl" -ForegroundColor Cyan
        & $YulorCmd connect $ConnectUrl
    } else {
        Write-Host "`nNext steps:"
        Write-Host "  yulor setup                                 # Interactive guided setup (pair + CLI check + autostart)"
        Write-Host "  yulor connect https://your-yulor.example.com"
        Write-Host "  # or for a local quick-start center:"
        Write-Host "  yulor connect http://localhost:4193`n"
    }
} finally {
    if (Test-Path $TmpDir) { Remove-Item -Recurse -Force $TmpDir }
}
