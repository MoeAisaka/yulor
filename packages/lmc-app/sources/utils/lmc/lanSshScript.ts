import type { LanSshDeviceOs } from '@/sync/apiAccounts';

const STRICT_SSH_PUBLIC_KEY_RE = /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{16,16384}(?: [A-Za-z0-9._@:+-]{1,128})?$/;

export function buildLanSshSetupScript(publicKey: string, targetOs: LanSshDeviceOs): string {
    const trimmed = publicKey.trim();
    if (!trimmed || !STRICT_SSH_PUBLIC_KEY_RE.test(trimmed)) return '';
    const safeKey = trimmed;

    if (targetOs === 'windows') {
        return [
            `$pubKey = '${safeKey}'`,
            'if (-not (Get-Service sshd -ErrorAction SilentlyContinue)) {',
            '  Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0',
            '}',
            'Start-Service sshd',
            'Set-Service -Name sshd -StartupType Automatic',
            "if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {",
            "  New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 | Out-Null",
            '}',
            '$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)',
            '$keyFile = if ($isAdmin) { "$env:ProgramData\\ssh\\administrators_authorized_keys" } else { "$env:USERPROFILE\\.ssh\\authorized_keys" }',
            'New-Item -ItemType Directory -Force -Path (Split-Path $keyFile) | Out-Null',
            'if (-not (Test-Path $keyFile) -or -not ((Get-Content $keyFile -Raw -ErrorAction SilentlyContinue) -like "*$pubKey*")) {',
            '  Add-Content -Path $keyFile -Value $pubKey -Encoding ascii',
            '}',
            'if ($isAdmin) {',
            '  icacls.exe $keyFile /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F" | Out-Null',
            '}',
            "$ips = (Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.InterfaceAlias -notlike '*Loopback*' } | Select-Object -ExpandProperty IPAddress) -join ', '",
            'Write-Host "`nDone! Username: $env:USERNAME | LAN IP(s): $ips" -ForegroundColor Green',
        ].join('\n');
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
