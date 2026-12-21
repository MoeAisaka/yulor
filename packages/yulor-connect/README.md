# Yulor Connect

Standalone, lightweight native desktop assistants for binding personal **Windows**, **macOS**, and **Linux** computers to a Yulor server without manual terminal commands.

## How It Works

1. Open **Personal PCs** (`我的个人电脑`) in Yulor Web and click **Copy Pairing Code** (`复制绑定口令`).
2. Launch **Yulor Connect** on your computer — it auto-reads the pairing link (`yulor-connect://pair?server=...&code=XXXX-XXXX`) from the clipboard.
3. Click **Bind This PC**:
   - Exchanges the short-lived 8-character pairing code via `POST /v1/lmc/ssh/connect/claim` for your account's SSH public key (zero private keys or AI credentials ever touch your PC).
   - Verifies strict SSH public-key syntax and same-origin report URL before touching local files.
   - Enables OpenSSH Server (Windows auto-installs via SHA-256-verified local LAN MSI / Windows Optional Features; macOS links straight to Remote Login settings) and writes your public key safely (refusing symlinks/junctions).
   - Reports your LAN IP and username back to Yulor Web so you can verify and upgrade to **Yulor Pro** with one click.

## Building & Self-Hosting

Place built artifacts under `${DATA_DIR}/assets/connect/` on your Yulor server (or configure `LMC_CONNECT_APP_WINDOWS_PATH`, `LMC_CONNECT_APP_MACOS_PATH`, `LMC_CONNECT_APP_LINUX_PATH`):

- **Windows** (`YulorConnect-win-x64.exe`, native .NET Framework 4.8 WPF with UAC manifest, zero runtime install):
  ```powershell
  powershell -ExecutionPolicy Bypass -File packages/yulor-connect/windows/build-windows.ps1
  ```
- **macOS** (`YulorConnect-macos.zip`, native universal `arm64 + x86_64` SwiftUI app):
  ```bash
  bash packages/yulor-connect/macos/build-macos.sh
  ```
- **Linux** (`YulorConnect-linux.sh`, native Python 3 Tkinter GUI with terminal fallback):
  ```bash
  chmod +x packages/yulor-connect/linux/YulorConnect-linux.sh
  ```
