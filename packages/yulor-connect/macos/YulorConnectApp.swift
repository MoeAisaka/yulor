// Yulor Connect for macOS — Native SwiftUI / AppKit standalone device-binding assistant.
// Compiles cleanly with `/usr/bin/swiftc` into a universal (arm64 + x86_64) .app bundle.
import AppKit
import Darwin
import Foundation
import SwiftUI

struct ClaimResponse: Decodable {
    let token: String?
    let publicKey: String?
    let targetOs: String?
    let reportUrl: String?
    let expiresAt: Double?
    let error: String?
    let message: String?
}

enum StepState {
    case idle, running, done, failed
}

enum ConnectCore {
    static let strictKeyPattern = #"^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{16,16384}(?: [A-Za-z0-9._@:+-]{1,128})?$"#
    static let normalizedCodePattern = #"^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$"#

    static func matches(_ value: String, pattern: String) -> Bool {
        return value.range(of: pattern, options: .regularExpression) != nil
    }

    static func normalizeCode(_ raw: String) -> String? {
        let stripped = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .uppercased()
            .replacingOccurrences(of: "-", with: "")
            .replacingOccurrences(of: " ", with: "")
        guard stripped.count == 8 else { return nil }
        let idx = stripped.index(stripped.startIndex, offsetBy: 4)
        let candidate = "\(stripped[..<idx])-\(stripped[idx...])"
        return matches(candidate, pattern: normalizedCodePattern) ? candidate : nil
    }

    static func normalizeServerOrigin(_ raw: String) -> String? {
        var trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if !trimmed.lowercased().hasPrefix("http://") && !trimmed.lowercased().hasPrefix("https://") {
            trimmed = "https://\(trimmed)"
        }
        guard let comps = URLComponents(string: trimmed),
              let scheme = comps.scheme?.lowercased(),
              (scheme == "http" || scheme == "https"),
              let host = comps.host, !host.isEmpty else { return nil }
        if let port = comps.port {
            return "\(scheme)://\(host):\(port)"
        }
        return "\(scheme)://\(host)"
    }

    static func parsePairingText(_ raw: String) -> (server: String?, code: String?)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        if trimmed.lowercased().hasPrefix("yulor-connect://") {
            guard let comps = URLComponents(string: trimmed), let items = comps.queryItems else { return nil }
            let rawServer = items.first(where: { $0.name == "server" || $0.name == "s" })?.value ?? ""
            let rawCode = items.first(where: { $0.name == "code" || $0.name == "c" })?.value ?? ""
            guard let s = normalizeServerOrigin(rawServer), let c = normalizeCode(rawCode) else { return nil }
            return (s, c)
        }
        if let c = normalizeCode(trimmed) {
            return (nil, c)
        }
        return nil
    }

    static func isSameOrigin(_ candidateUrl: String, expectedOrigin: String) -> Bool {
        guard let a = URLComponents(string: candidateUrl),
              let b = URLComponents(string: expectedOrigin),
              let sa = a.scheme?.lowercased(), let sb = b.scheme?.lowercased(),
              let ha = a.host?.lowercased(), let hb = b.host?.lowercased() else { return false }
        let pa = a.port ?? (sa == "https" ? 443 : 80)
        let pb = b.port ?? (sb == "https" ? 443 : 80)
        return sa == sb && ha == hb && pa == pb
    }

    static func probeLocalSshPort() -> Bool {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { close(fd) }
        var tv = timeval(tv_sec: 0, tv_usec: 350_000)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = in_port_t(22).bigEndian
        inet_pton(AF_INET, "127.0.0.1", &addr.sin_addr)
        let res = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return res == 0
    }

    static func isFakeIpRange(_ ip: String) -> Bool {
        guard ip.hasPrefix("198.") else { return false }
        let parts = ip.split(separator: ".")
        guard parts.count == 4, let second = Int(parts[1]) else { return false }
        return second == 18 || second == 19
    }

    static func collectLanIpv4s() -> [String] {
        var preferred: [String] = []
        var secondary: [String] = []
        var others: [String] = []
        var ifaddr: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&ifaddr) == 0, let first = ifaddr else { return [] }
        defer { freeifaddrs(ifaddr) }
        var ptr: UnsafeMutablePointer<ifaddrs>? = first
        while let cur = ptr {
            let flags = Int32(cur.pointee.ifa_flags)
            let isUp = (flags & IFF_UP) != 0 && (flags & IFF_RUNNING) != 0
            let isLoop = (flags & IFF_LOOPBACK) != 0
            if isUp && !isLoop, let sa = cur.pointee.ifa_addr, sa.pointee.sa_family == UInt8(AF_INET) {
                var hostBuf = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                if getnameinfo(sa, socklen_t(sa.pointee.sa_len), &hostBuf, socklen_t(hostBuf.count), nil, 0, NI_NUMERICHOST) == 0 {
                    let ip = String(cString: hostBuf)
                    let ifName = cur.pointee.ifa_name.map { String(cString: $0) } ?? ""
                    if !ip.hasPrefix("127.") && !ip.hasPrefix("169.254.") && ip != "0.0.0.0" && !isFakeIpRange(ip) {
                        let isPrivate = ip.hasPrefix("192.168.") || ip.hasPrefix("10.") || is172Private(ip)
                        let isVirtualIf = ifName.hasPrefix("utun") || ifName.hasPrefix("bridge") || ifName.hasPrefix("vmenet") || ifName.hasPrefix("docker") || ifName.hasPrefix("awdl") || ifName.hasPrefix("llw")
                        if (ifName == "en0" || ifName == "en1") && isPrivate {
                            if !preferred.contains(ip) { preferred.insert(ip, at: 0) }
                        } else if isPrivate && !isVirtualIf {
                            if !preferred.contains(ip) { preferred.append(ip) }
                        } else if isPrivate {
                            if !secondary.contains(ip) { secondary.append(ip) }
                        } else if !isVirtualIf && !others.contains(ip) {
                            others.append(ip)
                        }
                    }
                }
            }
            ptr = cur.pointee.ifa_next
        }
        return Array((preferred + secondary + others).prefix(8))
    }

    private static func is172Private(_ ip: String) -> Bool {
        guard ip.hasPrefix("172.") else { return false }
        let parts = ip.split(separator: ".")
        guard parts.count == 4, let second = Int(parts[1]) else { return false }
        return second >= 16 && second <= 31
    }

    private static func assertNotSymlink(_ path: String) throws {
        var st = stat()
        if lstat(path, &st) == 0 {
            if (st.st_mode & S_IFMT) == S_IFLNK {
                throw NSError(domain: "YulorConnect", code: 2, userInfo: [NSLocalizedDescriptionKey: "安全拦截：拒绝写入符号链接路径 \(path)"])
            }
        }
    }

    static func installAuthorizedKey(_ publicKey: String) throws {
        let trimmed = publicKey.trimmingCharacters(in: .whitespacesAndNewlines)
        guard matches(trimmed, pattern: strictKeyPattern) else {
            throw NSError(domain: "YulorConnect", code: 1, userInfo: [NSLocalizedDescriptionKey: "SSH 公钥格式校验失败"])
        }
        let home = NSHomeDirectory()
        let sshDir = (home as NSString).appendingPathComponent(".ssh")
        let akPath = (sshDir as NSString).appendingPathComponent("authorized_keys")
        try assertNotSymlink(sshDir)
        try FileManager.default.createDirectory(atPath: sshDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        chmod(sshDir, 0o700)
        try assertNotSymlink(akPath)

        let akUrl = URL(fileURLWithPath: akPath)
        var existingBytes = Data()
        if FileManager.default.fileExists(atPath: akPath) {
            // Never silently discard an unreadable or non-UTF-8 authorized_keys file.
            existingBytes = try Data(contentsOf: akUrl)
        }
        let existingText = String(decoding: existingBytes, as: UTF8.self)
        let lines = existingText.components(separatedBy: .newlines).map { $0.trimmingCharacters(in: .whitespaces) }
        if !lines.contains(trimmed) {
            var appendBytes = Data()
            if !existingBytes.isEmpty && existingBytes.last != 0x0A {
                appendBytes.append(0x0A)
            }
            appendBytes.append(Data((trimmed + "\n").utf8))
            if FileManager.default.fileExists(atPath: akPath) {
                let handle = try FileHandle(forWritingTo: akUrl)
                defer { try? handle.close() }
                try handle.seekToEnd()
                try handle.write(contentsOf: appendBytes)
            } else {
                try appendBytes.write(to: akUrl, options: .atomic)
            }
        }
        chmod(akPath, 0o600)
    }

    static func openRemoteLoginSettings() {
        let candidates = [
            "x-apple.systempreferences:com.apple.Sharing-Settings.extension?Services_RemoteLogin",
            "x-apple.systempreferences:com.apple.Sharing-Settings.extension",
            "x-apple.systempreferences:com.apple.preferences.sharing?Services_RemoteLogin",
        ]
        for raw in candidates {
            if let url = URL(string: raw), NSWorkspace.shared.open(url) {
                return
            }
        }
    }

    static func openLocalNetworkPrivacySettings() {
        let candidates = [
            "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork",
            "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_LocalNetwork",
            "x-apple.systempreferences:com.apple.preference.security",
        ]
        for raw in candidates {
            if let url = URL(string: raw), NSWorkspace.shared.open(url) {
                return
            }
        }
    }

    static func isLocalNetworkBlockedError(_ error: Error) -> Bool {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain && (ns.code == NSURLErrorNotConnectedToInternet || ns.code == NSURLErrorCannotConnectToHost) {
            return true
        }
        if ns.domain == NSPOSIXErrorDomain && (ns.code == Int(EHOSTUNREACH) || ns.code == Int(EPERM)) {
            return true
        }
        return false
    }
}

final class ConnectViewModel: ObservableObject {
    @Published var serverUrl: String = ""
    @Published var pairingCode: String = ""
    @Published var sshRunning: Bool = false
    @Published var busy: Bool = false
    @Published var clipboardNotice: String = ""
    @Published var clipboardNoticeOk: Bool = false
    @Published var bannerText: String? = nil
    @Published var bannerOk: Bool = false
    @Published var showLocalNetworkHint: Bool = false
    @Published var stepStates: [StepState] = [.idle, .idle, .idle]
    @Published var stepDetails: [String] = ["", "", ""]

    let zh: Bool = {
        let lang = (UserDefaults.standard.stringArray(forKey: "AppleLanguages")?.first
            ?? Locale.preferredLanguages.first
            ?? "zh").lowercased()
        return lang.hasPrefix("zh")
    }()
    private var lastAutoClipboard: String = ""
    private var pollTimer: Timer?

    init() {
        refreshSshStatus()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: true) { [weak self] _ in
            self?.refreshSshStatus()
        }
    }

    deinit {
        pollTimer?.invalidate()
    }

    func refreshSshStatus() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let ok = ConnectCore.probeLocalSshPort()
            DispatchQueue.main.async {
                self?.sshRunning = ok
            }
        }
    }

    func applyPairingInput(_ raw: String, sourceLabel: String? = nil) {
        guard let parsed = ConnectCore.parsePairingText(raw) else { return }
        if let s = parsed.server { serverUrl = s }
        if let c = parsed.code { pairingCode = c }
        clipboardNoticeOk = true
        clipboardNotice = sourceLabel ?? (zh ? "已识别绑定口令，点击下方按钮即可一键绑定。" : "Pairing code recognized. Ready to bind.")
    }

    func importClipboard(explicit: Bool) {
        guard !busy else { return }
        guard let str = NSPasteboard.general.string(forType: .string), !str.isEmpty else { return }
        if !explicit && str == lastAutoClipboard { return }
        if ConnectCore.parsePairingText(str) != nil {
            lastAutoClipboard = str
            applyPairingInput(str, sourceLabel: zh ? "已自动从剪贴板识别绑定口令，直接点下方按钮即可。" : "Imported pairing code from clipboard.")
        } else if explicit {
            clipboardNoticeOk = false
            clipboardNotice = zh ? "剪贴板未发现有效绑定口令，请先在 Yulor 网页点「复制绑定口令」。" : "No Yulor pairing code found in clipboard."
        }
    }

    func runBind() {
        guard !busy else { return }
        guard let origin = ConnectCore.normalizeServerOrigin(serverUrl) else {
            bannerOk = false
            bannerText = zh ? "请先填写有效的 Yulor 服务地址，或点击「从剪贴板识别」。" : "Enter a valid Yulor Server URL."
            return
        }
        guard let code = ConnectCore.normalizeCode(pairingCode) else {
            bannerOk = false
            bannerText = zh ? "绑定码格式无效，应为 8 位字符（例如 K7M9-P4Q2）。" : "Invalid 8-character pairing code."
            return
        }
        serverUrl = origin
        pairingCode = code
        busy = true
        bannerText = nil
        showLocalNetworkHint = false
        stepStates = [.running, .idle, .idle]
        stepDetails = [zh ? "正在连接 \(origin)…" : "Connecting to \(origin)...", "", ""]

        Task {
            do {
                guard let claimUrl = URL(string: "\(origin)/v1/lmc/ssh/connect/claim") else {
                    throw NSError(domain: "YulorConnect", code: 10, userInfo: [NSLocalizedDescriptionKey: "Invalid server URL"])
                }
                var req = URLRequest(url: claimUrl)
                req.httpMethod = "POST"
                req.timeoutInterval = 20
                req.setValue("application/json", forHTTPHeaderField: "Content-Type")
                req.httpBody = try JSONSerialization.data(withJSONObject: ["code": code])

                let (data, resp) = try await URLSession.shared.data(for: req)
                let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
                let claim = try? JSONDecoder().decode(ClaimResponse.self, from: data)
                guard status >= 200 && status < 300,
                      let pubKey = claim?.publicKey?.trimmingCharacters(in: .whitespacesAndNewlines),
                      let reportUrlStr = claim?.reportUrl,
                      ConnectCore.matches(pubKey, pattern: ConnectCore.strictKeyPattern) else {
                    let msg = claim?.error ?? claim?.message ?? (zh ? "绑定码无效或已过期，请在 Yulor 网页重新获取。" : "Invalid or expired pairing code.")
                    await MainActor.run {
                        self.stepStates[0] = .failed
                        self.stepDetails[0] = msg
                        self.bannerOk = false
                        self.bannerText = msg
                        self.busy = false
                    }
                    return
                }
                guard ConnectCore.isSameOrigin(reportUrlStr, expectedOrigin: origin),
                      let reportUrl = URL(string: reportUrlStr) else {
                    throw NSError(domain: "YulorConnect", code: 11, userInfo: [NSLocalizedDescriptionKey: zh ? "回传地址域名与当前服务器不一致，已拦截。" : "Blocked mismatched report URL origin."])
                }

                await MainActor.run {
                    self.stepStates[0] = .done
                    self.stepDetails[0] = self.zh ? "已获取账号免密公钥" : "Public key verified"
                    self.stepStates[1] = .running
                    self.stepDetails[1] = self.zh ? "正在写入 ~/.ssh/authorized_keys…" : "Installing SSH key..."
                }

                try ConnectCore.installAuthorizedKey(pubKey)
                let sshOk = ConnectCore.probeLocalSshPort()

                await MainActor.run {
                    self.sshRunning = sshOk
                    self.stepStates[1] = .done
                    self.stepDetails[1] = self.zh ? "免密公钥已安全写入（权限 0600）" : "Key written to ~/.ssh/authorized_keys (0600)"
                    self.stepStates[2] = .running
                    self.stepDetails[2] = self.zh ? "正在回传本机局域网信息…" : "Reporting LAN address..."
                }

                let ips = ConnectCore.collectLanIpv4s()
                guard let primaryIp = ips.first else {
                    throw NSError(domain: "YulorConnect", code: 12, userInfo: [NSLocalizedDescriptionKey: zh ? "未检测到可用局域网 IPv4 地址，请检查 Wi-Fi 或有线连接。" : "No usable LAN IPv4 address detected."])
                }
                let username = NSUserName()
                let hostname = Host.current().localizedName ?? ProcessInfo.processInfo.hostName
                var repReq = URLRequest(url: reportUrl)
                repReq.httpMethod = "POST"
                repReq.timeoutInterval = 15
                repReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
                repReq.httpBody = try JSONSerialization.data(withJSONObject: [
                    "username": username,
                    "hostname": hostname,
                    "ips": ips,
                    "os": "macos",
                ])
                let (_, repResp) = try await URLSession.shared.data(for: repReq)
                let repStatus = (repResp as? HTTPURLResponse)?.statusCode ?? 0
                guard repStatus >= 200 && repStatus < 300 else {
                    throw NSError(domain: "YulorConnect", code: 13, userInfo: [NSLocalizedDescriptionKey: zh ? "公钥已写入，但回传失败（HTTP \(repStatus)），可手动填 IP：\(primaryIp)" : "Key installed, but report failed. IP: \(primaryIp)"])
                }

                await MainActor.run {
                    self.stepStates[2] = .done
                    self.stepDetails[2] = "\(username)@\(primaryIp)"
                    self.bannerOk = true
                    self.bannerText = sshOk
                        ? (self.zh ? "本机配置已完成（\(username)@\(primaryIp)）！请切回 Yulor 网页点击「立即测试并保存」升级专业版。" : "Setup complete (\(username)@\(primaryIp))! Return to Yulor Web and click Verify & Save.")
                        : (self.zh ? "公钥与地址已回传（\(username)@\(primaryIp)），请先点击上方按钮开启「远程登录」，再回网页点保存。" : "Key & IP sent (\(username)@\(primaryIp)). Enable Remote Login above, then click Verify & Save in Yulor Web.")
                    self.busy = false
                }
            } catch {
                await MainActor.run {
                    let localNetBlocked = ConnectCore.isLocalNetworkBlockedError(error)
                    let errMsg = localNetBlocked
                        ? (self.zh
                            ? "macOS 拦截了本助手访问局域网服务：请在「系统设置 → 隐私与安全性 → 本地网络」中允许 Yulor Connect，然后再点重试。"
                            : "macOS blocked local-network access: allow Yulor Connect in System Settings > Privacy & Security > Local Network, then retry.")
                        : error.localizedDescription
                    for idx in 0..<self.stepStates.count where self.stepStates[idx] == .running {
                        self.stepStates[idx] = .failed
                        self.stepDetails[idx] = errMsg
                    }
                    self.showLocalNetworkHint = localNetBlocked
                    self.bannerOk = false
                    self.bannerText = errMsg
                    self.busy = false
                }
            }
        }
    }
}

struct ContentView: View {
    @ObservedObject var vm: ConnectViewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 12) {
                ZStack {
                    RoundedRectangle(cornerRadius: 11, style: .continuous)
                        .fill(Color(red: 0.145, green: 0.388, blue: 0.922))
                        .frame(width: 40, height: 40)
                    Text("Y")
                        .font(.system(size: 20, weight: .bold, design: .rounded))
                        .foregroundColor(.white)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(vm.zh ? "Yulor 设备连接助手" : "Yulor Connect")
                        .font(.system(size: 17, weight: .semibold))
                    Text(vm.zh ? "无需终端命令，一键绑定此 Mac 解锁专业版" : "Bind this Mac without touching Terminal")
                        .font(.system(size: 12))
                        .foregroundColor(.secondary)
                }
                Spacer()
            }

            // Live Remote Login Status Card
            HStack(spacing: 10) {
                Image(systemName: vm.sshRunning ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                    .foregroundColor(vm.sshRunning ? .green : .orange)
                    .font(.system(size: 16))
                VStack(alignment: .leading, spacing: 2) {
                    Text(vm.sshRunning
                         ? (vm.zh ? "远程登录已开启" : "Remote Login is ON")
                         : (vm.zh ? "需先开启系统「远程登录」" : "Enable macOS Remote Login"))
                        .font(.system(size: 12.5, weight: .semibold))
                    Text(vm.sshRunning
                         ? (vm.zh ? "本机 SSH 端口 22 已就绪" : "Local SSH port 22 is ready")
                         : (vm.zh ? "在系统设置 -> 通用 -> 共享中打开远程登录即可" : "Turn on Remote Login in System Settings > General > Sharing"))
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                }
                Spacer()
                if !vm.sshRunning {
                    Button(vm.zh ? "打开设置" : "Open Settings") {
                        ConnectCore.openRemoteLoginSettings()
                    }
                    .controlSize(.small)
                }
            }
            .padding(12)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(vm.sshRunning ? Color.green.opacity(0.08) : Color.orange.opacity(0.10)))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
                .stroke(vm.sshRunning ? Color.green.opacity(0.3) : Color.orange.opacity(0.35), lineWidth: 1))

            // Server + Pairing Code Card
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text(vm.zh ? "Yulor 服务地址" : "Yulor Server URL")
                        .font(.system(size: 12, weight: .semibold))
                    Spacer()
                    Button(vm.zh ? "从剪贴板识别" : "Paste from clipboard") {
                        vm.importClipboard(explicit: true)
                    }
                    .buttonStyle(.link)
                    .font(.system(size: 11.5))
                }
                TextField("https://yulor.example.com", text: $vm.serverUrl)
                    .textFieldStyle(.roundedBorder)
                    .onChange(of: vm.serverUrl) { val in
                        if val.lowercased().hasPrefix("yulor-connect://") { vm.applyPairingInput(val) }
                    }

                Text(vm.zh ? "8 位绑定码（网页端「添加设备」处复制）" : "8-Character Pairing Code")
                    .font(.system(size: 12, weight: .semibold))
                    .padding(.top, 2)
                TextField("XXXX-XXXX", text: $vm.pairingCode)
                    .textFieldStyle(.roundedBorder)
                    .font(.system(size: 15, weight: .semibold, design: .monospaced))
                    .onChange(of: vm.pairingCode) { val in
                        if val.lowercased().hasPrefix("yulor-connect://") { vm.applyPairingInput(val) }
                    }

                if !vm.clipboardNotice.isEmpty {
                    Text(vm.clipboardNotice)
                        .font(.system(size: 11.5))
                        .foregroundColor(vm.clipboardNoticeOk ? .green : .orange)
                }
            }
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(NSColor.controlBackgroundColor)))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.primary.opacity(0.1), lineWidth: 1))

            // 3-step progress card
            VStack(alignment: .leading, spacing: 8) {
                stepRow(0, title: vm.zh ? "1. 验证绑定口令并获取免密公钥" : "1. Verify pairing code & fetch key")
                stepRow(1, title: vm.zh ? "2. 安全写入 ~/.ssh/authorized_keys" : "2. Write ~/.ssh/authorized_keys safely")
                stepRow(2, title: vm.zh ? "3. 回传本机局域网地址到 Yulor 网页" : "3. Report LAN address to Yulor Web")
            }
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(Color(NSColor.controlBackgroundColor)))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.primary.opacity(0.1), lineWidth: 1))

            if let banner = vm.bannerText {
                VStack(alignment: .leading, spacing: 8) {
                    Text(banner)
                        .font(.system(size: 12))
                        .foregroundColor(vm.bannerOk ? .green : .red)
                        .fixedSize(horizontal: false, vertical: true)
                    if vm.showLocalNetworkHint && !vm.bannerOk {
                        Button(vm.zh ? "打开「本地网络」设置" : "Open Local Network Settings") {
                            ConnectCore.openLocalNetworkPrivacySettings()
                        }
                        .controlSize(.small)
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(vm.bannerOk ? Color.green.opacity(0.08) : Color.red.opacity(0.08)))
            }

            Button(action: { vm.runBind() }) {
                HStack {
                    if vm.busy { ProgressView().controlSize(.small).padding(.trailing, 4) }
                    Text(vm.busy ? (vm.zh ? "正在配置此 Mac…" : "Configuring...") : (vm.zh ? "一键绑定此 Mac" : "Bind This Mac"))
                        .font(.system(size: 14, weight: .semibold))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
            .disabled(vm.busy)
        }
        .padding(20)
        .frame(width: 448)
        .onAppear {
            vm.importClipboard(explicit: false)
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            vm.importClipboard(explicit: false)
            vm.refreshSshStatus()
        }
    }

    @ViewBuilder
    private func stepRow(_ index: Int, title: String) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Group {
                switch vm.stepStates[index] {
                case .idle:
                    Image(systemName: "circle").foregroundColor(.secondary)
                case .running:
                    ProgressView().controlSize(.small)
                case .done:
                    Image(systemName: "checkmark.circle.fill").foregroundColor(.green)
                case .failed:
                    Image(systemName: "xmark.circle.fill").foregroundColor(.red)
                }
            }
            .frame(width: 16, height: 16)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 12.5, weight: .medium))
                if !vm.stepDetails[index].isEmpty {
                    Text(vm.stepDetails[index])
                        .font(.system(size: 11.5))
                        .foregroundColor(.secondary)
                }
            }
            Spacer()
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    let vm = ConnectViewModel()
    var window: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let args = CommandLine.arguments
        if args.count > 1 {
            var idx = 1
            while idx < args.count {
                let a = args[idx]
                if a.lowercased().hasPrefix("yulor-connect://") {
                    vm.applyPairingInput(a)
                    break
                } else if a == "--pair" && idx + 1 < args.count {
                    vm.applyPairingInput(args[idx + 1])
                    break
                }
                idx += 1
            }
        }
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 448, height: 540),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        win.title = vm.zh ? "Yulor 设备连接助手" : "Yulor Connect"
        win.center()
        win.contentView = NSHostingView(rootView: ContentView(vm: vm))
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.window = win
    }

    func application(_ application: NSApplication, open urls: [URL]) {
        if let first = urls.first {
            vm.applyPairingInput(first.absoluteString)
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }
}

if CommandLine.arguments.contains("--self-test") {
    let parsed = ConnectCore.parsePairingText("yulor-connect://pair?server=https%3A%2F%2Fyulor.example.com&code=K7M9-P4Q2")
    let sameOk = ConnectCore.isSameOrigin("https://yulor.example.com/v1/lmc/ssh/setup/abc/report", expectedOrigin: "https://yulor.example.com")
    let sameBad = !ConnectCore.isSameOrigin("https://evil.example.net/report", expectedOrigin: "https://yulor.example.com")
    let keyOk = ConnectCore.matches("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleValidPublicKeyMaterial1234567890 user@yulor", pattern: ConnectCore.strictKeyPattern)
    let keyBad = !ConnectCore.matches("ssh-ed25519 AAAA'; calc", pattern: ConnectCore.strictKeyPattern)
    let ips = ConnectCore.collectLanIpv4s()
    let sshUp = ConnectCore.probeLocalSshPort()
    let ok = parsed?.server == "https://yulor.example.com" && parsed?.code == "K7M9-P4Q2" && sameOk && sameBad && keyOk && keyBad
    print("YULOR_CONNECT_MACOS_SELFTEST={\"platform\":\"macos\",\"ok\":\(ok),\"sameOriginGuard\":\(sameOk && sameBad),\"keyGuard\":\(keyOk && keyBad),\"lanIpCount\":\(ips.count),\"sshPort22\":\(sshUp)}")
    exit(ok ? 0 : 1)
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = AppDelegate()
app.delegate = delegate
app.run()
