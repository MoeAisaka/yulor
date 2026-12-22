#!/usr/bin/env bash
# Yulor Connect for Linux — Standalone GUI (Tkinter) + Terminal fallback device-binding assistant.
set -euo pipefail

if ! command -v python3 >/dev/null 2>&1; then
  echo "[!] Python 3 is required to run Yulor Connect on Linux." >&2
  exit 1
fi

PY_SRC=$(cat <<'PYEOF'
import getpass
import ipaddress
import json
import locale
import os
import re
import socket
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

STRICT_SSH_KEY_RE = re.compile(
    r"^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) "
    r"[A-Za-z0-9+/=]{16,16384}(?: [A-Za-z0-9._@:+-]{1,128})?$"
)
PAIRING_CODE_RE = re.compile(r"^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$")


def is_zh() -> bool:
    lang = (os.environ.get("LC_ALL") or os.environ.get("LANG") or (locale.getlocale()[0] or "")).lower()
    return lang.startswith("zh")


def normalize_code(raw: str):
    if not isinstance(raw, str):
        return None
    stripped = re.sub(r"[\s-]+", "", raw.strip().upper())
    if len(stripped) != 8:
        return None
    cand = f"{stripped[:4]}-{stripped[4:]}"
    return cand if PAIRING_CODE_RE.match(cand) else None


def is_loopback_or_private_host(host: str) -> bool:
    h = (host or "").strip().strip("[]").lower()
    if h in ("localhost", "::1") or h.endswith(".local"):
        return True
    try:
        ip = ipaddress.ip_address(h)
        return ip.is_loopback or ip.is_private
    except ValueError:
        return False


def normalize_server_origin(raw: str):
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip()
    if not text.lower().startswith(("http://", "https://")):
        text = "https://" + text
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        return None
    if parsed.scheme == "http" and not is_loopback_or_private_host(parsed.hostname):
        return None
    port = f":{parsed.port}" if parsed.port else ""
    return f"{parsed.scheme}://{parsed.hostname}{port}"


def parse_pairing_text(raw: str):
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip()
    if text.lower().startswith("yulor-connect://"):
        parsed = urllib.parse.urlparse(text)
        qs = urllib.parse.parse_qs(parsed.query)
        s = normalize_server_origin((qs.get("server") or qs.get("s") or [""])[0])
        c = normalize_code((qs.get("code") or qs.get("c") or [""])[0])
        if s and c:
            return (s, c)
        return None
    c = normalize_code(text)
    return (None, c) if c else None


def is_same_origin(candidate_url: str, expected_origin: str) -> bool:
    a = urllib.parse.urlparse(candidate_url)
    b = urllib.parse.urlparse(expected_origin)
    pa = a.port or (443 if a.scheme == "https" else 80)
    pb = b.port or (443 if b.scheme == "https" else 80)
    return a.scheme.lower() == b.scheme.lower() and (a.hostname or "").lower() == (b.hostname or "").lower() and pa == pb


def probe_ssh_port() -> bool:
    try:
        with socket.create_connection(("127.0.0.1", 22), timeout=0.4):
            return True
    except OSError:
        return False


def is_private_ipv4(ip: str) -> bool:
    if ip.startswith("192.168.") or ip.startswith("10."):
        return True
    if ip.startswith("172."):
        parts = ip.split(".")
        if len(parts) == 4 and parts[1].isdigit():
            return 16 <= int(parts[1]) <= 31
    return False


def is_fake_ip_range(ip: str) -> bool:
    if not ip.startswith("198."):
        return False
    parts = ip.split(".")
    return len(parts) == 4 and parts[1].isdigit() and int(parts[1]) in (18, 19)


def collect_lan_ipv4s():
    primary = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("192.0.2.1", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith(("127.", "169.254.")) and ip != "0.0.0.0" and not is_fake_ip_range(ip):
            primary.append(ip)
    except Exception:
        pass
    rest = []
    try:
        out = subprocess.check_output(["hostname", "-I"], stderr=subprocess.DEVNULL, text=True, timeout=3)
        for token in out.split():
            if "." in token and not token.startswith(("127.", "169.254.")) and token != "0.0.0.0" and not is_fake_ip_range(token):
                if token not in primary and token not in rest:
                    rest.append(token)
    except Exception:
        pass
    rest.sort(key=lambda ip: (0 if (ip.startswith("192.168.") or ip.startswith("10.")) else (1 if is_private_ipv4(ip) else 2)))
    return (primary + rest)[:8]


def install_authorized_key(public_key: str):
    trimmed = public_key.strip()
    if not STRICT_SSH_KEY_RE.match(trimmed):
        raise ValueError("Invalid SSH public key format")
    home = os.path.expanduser("~")
    ssh_dir = os.path.join(home, ".ssh")
    ak_path = os.path.join(ssh_dir, "authorized_keys")
    if os.path.islink(ssh_dir):
        raise RuntimeError(f"Refusing symlink directory: {ssh_dir}")
    os.makedirs(ssh_dir, mode=0o700, exist_ok=True)
    os.chmod(ssh_dir, 0o700)
    if os.path.islink(ak_path):
        raise RuntimeError(f"Refusing symlink file: {ak_path}")
    existing = ""
    if os.path.exists(ak_path):
        with open(ak_path, "r", encoding="utf-8", errors="ignore") as f:
            existing = f.read()
    lines = [line.strip() for line in existing.splitlines() if line.strip()]
    if trimmed not in lines:
        prefix = "\n" if existing and not existing.endswith("\n") else ""
        with open(ak_path, "a", encoding="utf-8") as f:
            f.write(prefix + trimmed + "\n")
    os.chmod(ak_path, 0o600)


def post_json(url: str, payload: dict, timeout: int = 20):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="ignore")
        try:
            body = json.loads(raw)
        except Exception:
            body = {"message": raw or f"HTTP {err.code}"}
        return err.code, body


def perform_bind(server_raw: str, code_raw: str, progress_cb=None):
    zh = is_zh()
    origin = normalize_server_origin(server_raw)
    code = normalize_code(code_raw)
    if not origin:
        raise ValueError("请先填写有效的 Yulor 服务地址" if zh else "Enter a valid Yulor Server URL")
    if not code:
        raise ValueError("绑定码格式无效，应为 8 位字符（例如 K7M9-P4Q2）" if zh else "Invalid 8-character pairing code")

    if progress_cb:
        progress_cb(0, "running", f"连接 {origin}…" if zh else f"Connecting to {origin}...")
    status, claim = post_json(f"{origin}/v1/lmc/ssh/connect/claim", {"code": code})
    if status < 200 or status >= 300 or not claim.get("publicKey"):
        msg = claim.get("error") or claim.get("message") or ("绑定码无效或已过期，请在网页重新获取" if zh else "Invalid or expired pairing code")
        if progress_cb:
            progress_cb(0, "error", msg)
        raise RuntimeError(msg)
    pub_key = claim["publicKey"].strip()
    report_url = claim.get("reportUrl", "")
    if not STRICT_SSH_KEY_RE.match(pub_key):
        raise RuntimeError("服务端返回的公钥格式校验失败" if zh else "Invalid SSH public key from server")
    if not is_same_origin(report_url, origin):
        raise RuntimeError("回传地址与当前服务器域名不一致，已拦截" if zh else "Blocked mismatched report URL origin")
    if progress_cb:
        progress_cb(0, "done", "已获取账号免密公钥" if zh else "Public key verified")

    if progress_cb:
        progress_cb(1, "running", "正在写入 ~/.ssh/authorized_keys…" if zh else "Writing ~/.ssh/authorized_keys...")
    install_authorized_key(pub_key)
    ssh_ok = probe_ssh_port()
    if progress_cb:
        progress_cb(1, "done", "免密公钥已安全写入（权限 0600）" if zh else "Key written (0600)")

    if progress_cb:
        progress_cb(2, "running", "正在回传本机局域网信息…" if zh else "Reporting LAN IP...")
    ips = collect_lan_ipv4s()
    if not ips:
        raise RuntimeError("未检测到可用局域网 IPv4 地址" if zh else "No usable LAN IPv4 detected")
    username = getpass.getuser()
    hostname = socket.gethostname().split(".")[0]
    r_status, _ = post_json(report_url, {
        "username": username,
        "hostname": hostname,
        "ips": ips,
        "os": "linux",
    }, timeout=15)
    if r_status < 200 or r_status >= 300:
        raise RuntimeError(f"公钥已写入，但回传失败（HTTP {r_status}），可手动填写 IP：{ips[0]}")
    if progress_cb:
        progress_cb(2, "done", f"{username}@{ips[0]}")
    return username, ips[0], ssh_ok


def run_self_test():
    parsed = parse_pairing_text("yulor-connect://pair?server=https%3A%2F%2Fyulor.example.com&code=K7M9-P4Q2")
    same_ok = is_same_origin("https://yulor.example.com/v1/lmc/ssh/setup/abc/report", "https://yulor.example.com")
    same_bad = not is_same_origin("https://evil.example.net/report", "https://yulor.example.com")
    key_ok = bool(STRICT_SSH_KEY_RE.match("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleValidPublicKeyMaterial1234567890 user@yulor"))
    key_bad = not bool(STRICT_SSH_KEY_RE.match("ssh-ed25519 AAAA'; rm -rf /"))
    http_guard = (
        normalize_server_origin("http://192.168.1.10:4193") == "http://192.168.1.10:4193"
        and normalize_server_origin("http://public.example.com") is None
        and normalize_server_origin("http://10.example.com") is None
    )
    ips = collect_lan_ipv4s()
    ok = parsed == ("https://yulor.example.com", "K7M9-P4Q2") and same_ok and same_bad and key_ok and key_bad and http_guard
    print("YULOR_CONNECT_LINUX_SELFTEST=" + json.dumps({
        "platform": "linux",
        "ok": ok,
        "sameOriginGuard": same_ok and same_bad,
        "httpGuard": http_guard,
        "keyGuard": key_ok and key_bad,
        "lanIpCount": len(ips),
        "sshPort22": probe_ssh_port(),
    }))
    return 0 if ok else 1


def run_gui(initial_pair: str = ""):
    import threading
    import tkinter as tk
    from tkinter import ttk

    zh = is_zh()
    root = tk.Tk()
    root.title("Yulor 设备连接助手" if zh else "Yulor Connect")
    root.geometry("460x540")
    root.resizable(False, False)
    root.configure(bg="#F8FAFC")

    style = ttk.Style()
    try:
        style.theme_use("clam")
    except Exception:
        pass

    server_var = tk.StringVar()
    code_var = tk.StringVar()
    hint_var = tk.StringVar(value="提示：在 Yulor 网页点「复制绑定口令」后会自动识别。" if zh else "Copy the pairing code in Yulor Web to auto-fill.")
    status_var = tk.StringVar(value="")

    frame = tk.Frame(root, bg="#F8FAFC", padx=20, pady=18)
    frame.pack(fill="both", expand=True)

    tk.Label(frame, text="Yulor 设备连接助手" if zh else "Yulor Connect", font=("Sans", 15, "bold"), bg="#F8FAFC", fg="#0F172A").pack(anchor="w")
    tk.Label(frame, text="一键绑定此 Linux 电脑，解锁 Yulor 专业版" if zh else "Bind this Linux PC without manual SSH commands", font=("Sans", 10), bg="#F8FAFC", fg="#64748B").pack(anchor="w", pady=(2, 12))

    ssh_up = probe_ssh_port()
    ssh_banner = tk.Label(
        frame,
        text=("✓ OpenSSH 服务已运行（端口 22）" if ssh_up else "! 未检测到端口 22，请确保已安装并启动 openssh-server")
        if zh else ("✓ OpenSSH running on port 22" if ssh_up else "! Port 22 closed; ensure openssh-server is running"),
        bg="#F0FDF4" if ssh_up else "#FFFBEB",
        fg="#15803D" if ssh_up else "#B45309",
        padx=10, pady=7, anchor="w", font=("Sans", 9, "bold"),
    )
    ssh_banner.pack(fill="x", pady=(0, 12))

    card = tk.Frame(frame, bg="#FFFFFF", highlightbackground="#E2E8F0", highlightthickness=1, padx=14, pady=12)
    card.pack(fill="x", pady=(0, 12))

    def try_paste(_explicit=False):
        try:
            clip = root.clipboard_get()
        except Exception:
            return
        parsed = parse_pairing_text(clip)
        if parsed:
            if parsed[0]:
                server_var.set(parsed[0])
            if parsed[1]:
                code_var.set(parsed[1])
            hint_var.set("已自动识别剪贴板绑定口令，直接点下方按钮即可。" if zh else "Imported pairing code from clipboard.")

    top_row = tk.Frame(card, bg="#FFFFFF")
    top_row.pack(fill="x")
    tk.Label(top_row, text="Yulor 服务地址" if zh else "Yulor Server URL", font=("Sans", 9, "bold"), bg="#FFFFFF", fg="#334155").pack(side="left")
    tk.Button(top_row, text="从剪贴板识别" if zh else "Paste", command=lambda: try_paste(True), bg="#EFF6FF", fg="#2563EB", relief="flat", padx=8, pady=2, font=("Sans", 9)).pack(side="right")

    tk.Entry(card, textvariable=server_var, font=("Sans", 10), relief="solid", bd=1).pack(fill="x", ipady=5, pady=(4, 10))
    tk.Label(card, text="8 位绑定码" if zh else "8-Character Pairing Code", font=("Sans", 9, "bold"), bg="#FFFFFF", fg="#334155").pack(anchor="w")
    tk.Entry(card, textvariable=code_var, font=("Monospace", 13, "bold"), relief="solid", bd=1).pack(fill="x", ipady=5, pady=(4, 6))
    tk.Label(card, textvariable=hint_var, font=("Sans", 9), bg="#FFFFFF", fg="#64748B", wraplength=390, justify="left").pack(anchor="w")

    steps_frame = tk.Frame(frame, bg="#FFFFFF", highlightbackground="#E2E8F0", highlightthickness=1, padx=14, pady=10)
    steps_frame.pack(fill="x", pady=(0, 12))
    step_labels = []
    titles = (
        ["1. 验证绑定口令并获取免密公钥", "2. 安全写入 ~/.ssh/authorized_keys", "3. 回传本机局域网地址"]
        if zh else ["1. Verify pairing code & fetch key", "2. Write ~/.ssh/authorized_keys", "3. Report LAN IP to Yulor"]
    )
    for t in titles:
        lbl = tk.Label(steps_frame, text=f"• {t}", font=("Sans", 9), bg="#FFFFFF", fg="#334155", anchor="w", justify="left", wraplength=390)
        lbl.pack(fill="x", pady=3)
        step_labels.append((t, lbl))

    status_lbl = tk.Label(frame, textvariable=status_var, font=("Sans", 9), bg="#F8FAFC", fg="#15803D", wraplength=410, justify="left")
    status_lbl.pack(fill="x", pady=(0, 10))

    btn = tk.Button(frame, text="一键绑定此电脑" if zh else "Bind This PC", bg="#2563EB", fg="#FFFFFF", activeforeground="#FFFFFF", activebackground="#1D4ED8", relief="flat", font=("Sans", 11, "bold"), pady=8)
    btn.pack(fill="x")

    def on_bind():
        btn.config(state="disabled", text="正在配置…" if zh else "Configuring...")
        status_var.set("")

        def progress(idx, state, detail):
            prefix = {"running": "…", "done": "✓", "error": "!"}.get(state, "•")
            color = {"running": "#2563EB", "done": "#15803D", "error": "#DC2626"}.get(state, "#334155")
            base, lbl = step_labels[idx]
            root.after(0, lambda: lbl.config(text=f"{prefix} {base} — {detail}" if detail else f"{prefix} {base}", fg=color))

        def worker():
            try:
                user, ip, up = perform_bind(server_var.get(), code_var.get(), progress)
                msg = (
                    f"已完成（{user}@{ip}）！请回到 Yulor 网页点击「立即测试并保存」。"
                    if up else f"公钥与地址已回传（{user}@{ip}），请先启动 openssh-server 再在网页点保存。"
                ) if zh else f"Done ({user}@{ip})! Return to Yulor Web and click Verify & Save."
                root.after(0, lambda: (status_lbl.config(fg="#15803D"), status_var.set(msg)))
            except Exception as exc:
                root.after(0, lambda: (status_lbl.config(fg="#DC2626"), status_var.set(str(exc))))
            finally:
                root.after(0, lambda: btn.config(state="normal", text="一键绑定此电脑" if zh else "Bind This PC"))

        threading.Thread(target=worker, daemon=True).start()

    btn.config(command=on_bind)
    if initial_pair:
        parsed = parse_pairing_text(initial_pair)
        if parsed:
            if parsed[0]:
                server_var.set(parsed[0])
            if parsed[1]:
                code_var.set(parsed[1])
    else:
        try_paste(False)

    root.mainloop()
    return 0


def run_cli(initial_pair: str = ""):
    zh = is_zh()
    print("=== " + ("Yulor 设备连接助手 (Linux)" if zh else "Yulor Connect (Linux)") + " ===")
    server, code = (None, None)
    if initial_pair:
        parsed = parse_pairing_text(initial_pair)
        if parsed:
            server, code = parsed
    if not server or not code:
        try:
            raw = input(("请粘贴 Yulor 网页复制的绑定口令或服务地址: " if zh else "Paste pairing link or Server URL: ")).strip()
            parsed = parse_pairing_text(raw)
            if parsed and parsed[0] and parsed[1]:
                server, code = parsed
            else:
                server = raw
                code = input(("请输入 8 位绑定码 (XXXX-XXXX): " if zh else "Enter 8-character pairing code: ")).strip()
        except (EOFError, KeyboardInterrupt):
            print(
                "[ERROR] 未能读取终端输入；也可直接传入参数：./YulorConnect-linux.sh --pair 'yulor-connect://pair?...'"
                if zh else "[ERROR] Terminal input closed. You can also pass: ./YulorConnect-linux.sh --pair 'yulor-connect://pair?...'",
                file=sys.stderr,
            )
            return 1
    try:
        user, ip, up = perform_bind(server, code, lambda i, s, d: print(f"[{i+1}/3] {s}: {d}"))
        print(f"[OK] {user}@{ip} (sshd={'running' if up else 'port-22-closed'})")
        return 0
    except Exception as exc:
        print(f"[ERROR] {exc}", file=sys.stderr)
        return 1


def main():
    args = sys.argv[1:]
    if "--self-test" in args:
        return run_self_test()
    initial_pair = ""
    for i, a in enumerate(args):
        if a.lower().startswith("yulor-connect://"):
            initial_pair = a
        elif a == "--pair" and i + 1 < len(args):
            initial_pair = args[i + 1]
    has_display = bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))
    if has_display and "--cli" not in args:
        try:
            return run_gui(initial_pair)
        except Exception:
            pass
    return run_cli(initial_pair)


if __name__ == "__main__":
    sys.exit(main())
PYEOF
)
exec python3 -c "$PY_SRC" "$@"
