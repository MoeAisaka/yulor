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
#
# The download is verified against the release's SHA256SUMS.txt and the install aborts when the
# checksum file is missing/unreachable, has no entry, or does not match. To install unverified
# (not recommended): run the saved script with -SkipChecksum, or set $env:YULOR_SKIP_CHECKSUM="1".
param(
    [switch]$SkipChecksum
)
$ErrorActionPreference = 'Stop'

$Repo = if ($env:YULOR_REPO) { $env:YULOR_REPO } else { 'MoeAisaka/yulor' }
$Version = if ($env:YULOR_CLI_VERSION) { $env:YULOR_CLI_VERSION } else { 'latest' }
$ConnectUrl = $env:YULOR_CONNECT
$RunSetup = ($env:YULOR_SETUP -eq '1' -or $env:YULOR_SETUP -eq 'true')
$InstallRoot = if ($env:YULOR_CLI_DIR) { $env:YULOR_CLI_DIR } else { Join-Path $HOME '.yulor\cli' }
$BinDir = if ($env:YULOR_BIN_DIR) { $env:YULOR_BIN_DIR } else { Join-Path $HOME '.local\bin' }
$SkipChecksumEffective = $SkipChecksum.IsPresent -or ($env:YULOR_SKIP_CHECKSUM -eq '1')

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

    # Fail closed: install only a download whose SHA-256 matches the release's SHA256SUMS.txt.
    if ($SkipChecksumEffective) {
        Write-Host "`nwarning: checksum verification skipped (-SkipChecksum / YULOR_SKIP_CHECKSUM=1) -- installing WITHOUT SHA-256 verification (not recommended)." -ForegroundColor Yellow
    } else {
        try {
            Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS.txt" -OutFile $SumsPath -UseBasicParsing
        } catch {
            throw "Could not download $BaseUrl/SHA256SUMS.txt, so the download cannot be verified. Refusing to install. Re-run later, or use -SkipChecksum / YULOR_SKIP_CHECKSUM=1 to install unverified (not recommended)."
        }
        $expectedLine = Get-Content $SumsPath | Where-Object { $_ -match '^\s*[0-9A-Fa-f]{64}\s+\*?yulor-cli\.tar\.gz\s*$' } | Select-Object -First 1
        if (-not $expectedLine) {
            throw 'SHA256SUMS.txt has no valid entry for yulor-cli.tar.gz. Refusing to install. Use -SkipChecksum / YULOR_SKIP_CHECKSUM=1 to install unverified (not recommended).'
        }
        $expected = ($expectedLine.Trim() -split '\s+')[0].ToLowerInvariant()
        $actual = (Get-FileHash -Path $TarPath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($expected -ne $actual) {
            throw "SHA-256 checksum mismatch! Expected $expected, got $actual. Refusing to install."
        }
        Write-Host "Verified SHA-256: $actual" -ForegroundColor Gray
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
