import type { LanSshDeviceOs } from '@/sync/apiAccounts';

const STRICT_SSH_PUBLIC_KEY_RE = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{16,16384}(?: [A-Za-z0-9._@:+-]{1,128})?$/;

function encodeUtf16LeBase64(input: string): string {
    const bytes = new Uint8Array(input.length * 2);
    for (let i = 0; i < input.length; i++) {
        const code = input.charCodeAt(i);
        bytes[i * 2] = code & 0xff;
        bytes[i * 2 + 1] = (code >>> 8) & 0xff;
    }
    if (typeof btoa === 'function') {
        let binary = '';
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary);
    }
    return Buffer.from(bytes).toString('base64');
}

export interface BuildLanSshSetupScriptOptions {
    localMsi?: {
        url: string;
        sha256: string;
    } | null;
}

const SAFE_MSI_URL_RE = /^https?:\/\/[^'"`$\r\n\0\s;&|<>]+$/;
const SAFE_SHA256_RE = /^[a-f0-9]{64}$/i;

export function buildLanSshSetupScript(
    publicKey: string,
    targetOs: LanSshDeviceOs,
    opts?: BuildLanSshSetupScriptOptions,
): string {
    const trimmed = publicKey.trim();
    if (!trimmed || !STRICT_SSH_PUBLIC_KEY_RE.test(trimmed)) return '';
    const safeKey = trimmed;

    if (targetOs === 'windows') {
        const msiUrl = opts?.localMsi?.url && SAFE_MSI_URL_RE.test(opts.localMsi.url.trim())
            ? opts.localMsi.url.trim()
            : null;
        const msiSha = opts?.localMsi?.sha256 && SAFE_SHA256_RE.test(opts.localMsi.sha256.trim())
            ? opts.localMsi.sha256.trim().toLowerCase()
            : null;
        const lines = [
            `$pubKey = '${safeKey}'`,
            'try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch {}',
            '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            '$s = Get-Service sshd -EA 0',
            "if (-not $isAdmin -and (-not $s -or $s.Status -ne 'Running')) { Write-Host '[!] Run PowerShell as Administrator and retry.' -ForegroundColor Red; return }",
            "if (-not $s) { $inst = 'C:\\Program Files\\OpenSSH\\install-sshd.ps1'; if (Test-Path $inst) { & $inst | Out-Null; $s = Get-Service sshd -EA 0 } }",
        ];
        if (msiUrl && msiSha) {
            lines.push(
                'if (-not $s) {',
                '  $msi = Join-Path $env:TEMP ("yulor-openssh-" + [guid]::NewGuid().ToString("N") + ".msi")',
                '  try {',
                `    Invoke-WebRequest -UseBasicParsing -Uri '${msiUrl}' -OutFile $msi -TimeoutSec 30`,
                `    if ((Get-FileHash -Path $msi -Algorithm SHA256).Hash.ToLowerInvariant() -ne '${msiSha}') { throw 'MSI checksum mismatch' }`,
                "    Start-Process msiexec.exe -ArgumentList @('/i', $msi, '/qn', '/norestart') -Wait | Out-Null",
                '  } catch { Write-Host ("Local OpenSSH MSI skipped: " + $_.Exception.Message) -ForegroundColor Yellow } finally { if (Test-Path $msi) { Remove-Item -Force -EA 0 $msi } }',
                "  $s = Get-Service sshd -EA 0; if (-not $s -and (Test-Path 'C:\\Program Files\\OpenSSH\\install-sshd.ps1')) { & 'C:\\Program Files\\OpenSSH\\install-sshd.ps1' | Out-Null; $s = Get-Service sshd -EA 0 }",
                '}',
            );
        }
        lines.push(
            'if (-not $s -and (Get-Command winget -EA 0)) {',
            '  winget install --id Microsoft.OpenSSH.Beta -e --accept-source-agreements --accept-package-agreements',
            "  if (Test-Path 'C:\\Program Files\\OpenSSH\\install-sshd.ps1') { & 'C:\\Program Files\\OpenSSH\\install-sshd.ps1' | Out-Null }",
            '  $s = Get-Service sshd -EA 0',
            '}',
            'if (-not $s) {',
            '  try { Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 -EA Stop | Out-Null } catch { Write-Host ("Add-WindowsCapability failed: " + $_.Exception.Message) -ForegroundColor Yellow }',
            '  $s = Get-Service sshd -EA 0',
            '}',
            'if (-not $s) {',
            "  Write-Host '[!] sshd not installed (Windows Update/WSUS blocked or offline).' -ForegroundColor Red",
            "  Write-Host 'Fix 1: Settings -> System -> Optional features -> Add OpenSSH Server, then re-run.' -ForegroundColor Yellow",
            "  Write-Host 'Fix 2: Install OpenSSH-Win64-*.msi from https://github.com/PowerShell/Win32-OpenSSH/releases, then re-run.' -ForegroundColor Yellow",
            '  return',
            '}',
            'if ($isAdmin) {',
            '  Start-Service sshd; Set-Service -Name sshd -StartupType Automatic',
            "  if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -EA 0)) { New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null }",
            '}',
            '$f = if ($isAdmin) { "$env:ProgramData\\ssh\\administrators_authorized_keys" } else { "$env:USERPROFILE\\.ssh\\authorized_keys" }',
            'New-Item -ItemType Directory -Force -Path (Split-Path $f) | Out-Null',
            'if (-not (Test-Path $f) -or -not ((Get-Content $f -Raw -EA 0) -like "*$pubKey*")) { Add-Content -Path $f -Value $pubKey -Encoding ascii }',
            'if ($isAdmin) { icacls.exe $f /inheritance:r /grant "*S-1-5-32-544:F" /grant "*S-1-5-18:F" | Out-Null }',
            "$ips = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notlike '*Loopback*' } | Select-Object -ExpandProperty IPAddress) -join ', '",
            'Write-Host "`nDone! Username: $env:USERNAME | LAN IP(s): $ips" -ForegroundColor Green',
        );
        return lines.join('\n');
    }

    if (targetOs === 'macos') {
        return [
            `PUBKEY='${safeKey}'`,
            'mkdir -p ~/.ssh && chmod 700 ~/.ssh',
            'touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys',
            'grep -qxF "$PUBKEY" ~/.ssh/authorized_keys || printf \'%s\\n\' "$PUBKEY" >> ~/.ssh/authorized_keys',
            'LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || ifconfig | awk \'/inet / && $2 !~ /^127\\./ {print $2; exit}\')',
            'echo "Done! Username: $(whoami) | LAN IP: ${LAN_IP:-unknown}"',
        ].join('\n');
    }

    return [
        `PUBKEY='${safeKey}'`,
        'mkdir -p ~/.ssh && chmod 700 ~/.ssh',
        'touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys',
        'grep -qxF "$PUBKEY" ~/.ssh/authorized_keys || printf \'%s\\n\' "$PUBKEY" >> ~/.ssh/authorized_keys',
        'echo "Done! Username: $(whoami) | LAN IP: $(hostname -I 2>/dev/null | awk \'{print $1}\')"',
    ].join('\n');
}

/**
 * Wraps the validated Windows PowerShell LAN SSH setup script into a single-line
 * `powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ...` command
 * that executes cleanly whether pasted into CMD (`cmd.exe`) or PowerShell.
 */
export function buildLanSshWindowsCmdCommand(
    publicKey: string,
    opts?: BuildLanSshSetupScriptOptions,
): string {
    const script = buildLanSshSetupScript(publicKey, 'windows', opts);
    if (!script) return '';
    return `powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encodeUtf16LeBase64(script)}`;
}

/**
 * Generates a post-Companion-install hardening script that restricts the member's
 * `authorized_keys` entry to port-forwarding ONLY for `127.0.0.1:<companionPort>`
 * (disabling interactive SSH shell, PTY, agent forwarding, and scp). Even if the
 * shared host were compromised, the SSH key can only talk to Yulor Companion under
 * the member's local policy.json guardrails.
 */
export function buildLanSshStrictTunnelLockScript(
    publicKey: string,
    targetOs: LanSshDeviceOs,
    companionPort: number,
): string {
    const trimmed = publicKey.trim();
    if (!trimmed || !STRICT_SSH_PUBLIC_KEY_RE.test(trimmed)) return '';
    const port = Math.round(Number(companionPort));
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return '';
    const lockedLine = `restrict,port-forwarding,permitopen="127.0.0.1:${port}" ${trimmed}`;

    if (targetOs === 'windows') {
        return [
            `$pubKey = '${trimmed}'`,
            `$locked = '${lockedLine}'`,
            '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            '$files = @("$env:USERPROFILE\\.ssh\\authorized_keys")',
            'if ($isAdmin) { $files = @("$env:ProgramData\\ssh\\administrators_authorized_keys") + $files }',
            '$updated = 0',
            'foreach ($f in $files) {',
            '  if (-not (Test-Path $f)) { continue }',
            '  $lines = @(Get-Content $f -EA 0)',
            '  $matched = $false',
            '  $next = foreach ($line in $lines) { if ($line -like "*$pubKey*") { $matched = $true; $locked } else { $line } }',
            '  if ($matched) {',
            '    Set-Content -Path $f -Value $next -Encoding ascii',
            '    if ($f -like "*administrators_authorized_keys") { icacls.exe $f /inheritance:r /grant "*S-1-5-32-544:F" /grant "*S-1-5-18:F" | Out-Null }',
            '    $updated++',
            '  }',
            '}',
            'if ($updated -gt 0) { Write-Host "[OK] Locked SSH key to Companion tunnel 127.0.0.1:' + port + ' only (shell/scp disabled)." -ForegroundColor Green } else { Write-Host "[!] Matching SSH public key not found in authorized_keys." -ForegroundColor Yellow }',
        ].join('\n');
    }

    return [
        `PUBKEY='${trimmed}'`,
        `LOCKED='${lockedLine}'`,
        'AK="$HOME/.ssh/authorized_keys"',
        'if [ ! -f "$AK" ]; then echo "[!] $AK not found"; exit 1; fi',
        'TMP="$AK.yulor.tmp.$$"',
        'awk -v k="$PUBKEY" -v r="$LOCKED" \'index($0, k) > 0 { print r; found=1; next } { print } END { if (!found) exit 2 }\' "$AK" > "$TMP" && chmod 600 "$TMP" && mv "$TMP" "$AK" && echo "[OK] Locked SSH key to Companion tunnel 127.0.0.1:' + port + ' only (shell/scp disabled)." || { rm -f "$TMP"; echo "[!] Matching SSH public key not found in $AK"; }',
    ].join('\n');
}

/**
 * Restores a strict-tunnel-locked `authorized_keys` entry back to the standard key line
 * (needed temporarily before upgrading or uninstalling Yulor Companion over SSH/SCP).
 */
export function buildLanSshUnlockTunnelScript(
    publicKey: string,
    targetOs: LanSshDeviceOs,
): string {
    const trimmed = publicKey.trim();
    if (!trimmed || !STRICT_SSH_PUBLIC_KEY_RE.test(trimmed)) return '';

    if (targetOs === 'windows') {
        return [
            `$pubKey = '${trimmed}'`,
            '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            '$files = @("$env:USERPROFILE\\.ssh\\authorized_keys")',
            'if ($isAdmin) { $files = @("$env:ProgramData\\ssh\\administrators_authorized_keys") + $files }',
            '$updated = 0',
            'foreach ($f in $files) {',
            '  if (-not (Test-Path $f)) { continue }',
            '  $lines = @(Get-Content $f -EA 0)',
            '  $matched = $false',
            '  $next = foreach ($line in $lines) { if ($line -like "*$pubKey*") { $matched = $true; $pubKey } else { $line } }',
            '  if ($matched) {',
            '    Set-Content -Path $f -Value $next -Encoding ascii',
            '    if ($f -like "*administrators_authorized_keys") { icacls.exe $f /inheritance:r /grant "*S-1-5-32-544:F" /grant "*S-1-5-18:F" | Out-Null }',
            '    $updated++',
            '  }',
            '}',
            'if ($updated -gt 0) { Write-Host "[OK] Restored standard SSH access for Companion update/maintenance." -ForegroundColor Green } else { Write-Host "[!] Matching SSH public key not found in authorized_keys." -ForegroundColor Yellow }',
        ].join('\n');
    }

    return [
        `PUBKEY='${trimmed}'`,
        'AK="$HOME/.ssh/authorized_keys"',
        'if [ ! -f "$AK" ]; then echo "[!] $AK not found"; exit 1; fi',
        'TMP="$AK.yulor.tmp.$$"',
        'awk -v k="$PUBKEY" \'index($0, k) > 0 { print k; found=1; next } { print } END { if (!found) exit 2 }\' "$AK" > "$TMP" && chmod 600 "$TMP" && mv "$TMP" "$AK" && echo "[OK] Restored standard SSH access for Companion update/maintenance." || { rm -f "$TMP"; echo "[!] Matching SSH public key not found in $AK"; }',
    ].join('\n');
}
