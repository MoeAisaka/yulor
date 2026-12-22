// Yulor Connect for Windows — Native WPF standalone device-binding assistant.
// Targets .NET Framework 4.8 (preinstalled on Windows 10 & Windows 11, zero extra runtime).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Shapes;

namespace YulorConnect
{
    internal sealed class ClaimPayload
    {
        public string token { get; set; }
        public string publicKey { get; set; }
        public string targetOs { get; set; }
        public string reportUrl { get; set; }
        public long expiresAt { get; set; }
        public string localMsiUrl { get; set; }
        public string localMsiSha256 { get; set; }
        public string error { get; set; }
        public string message { get; set; }
    }

    internal static class ConnectCore
    {
        internal static readonly Regex StrictSshPublicKeyRe = new Regex(
            @"^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) [A-Za-z0-9+/=]{16,16384}(?: [A-Za-z0-9._@:+-]{1,128})?$",
            RegexOptions.Compiled);

        internal static readonly Regex NormalizedCodeRe = new Regex(
            @"^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$",
            RegexOptions.Compiled);

        internal static readonly Regex Sha256HexRe = new Regex(@"^[a-f0-9]{64}$", RegexOptions.Compiled);

        internal static bool TryNormalizeCode(string raw, out string formatted)
        {
            formatted = null;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            var stripped = Regex.Replace(raw.Trim().ToUpperInvariant(), @"[\s-]+", "");
            if (stripped.Length != 8) return false;
            var candidate = stripped.Substring(0, 4) + "-" + stripped.Substring(4, 4);
            if (!NormalizedCodeRe.IsMatch(candidate)) return false;
            formatted = candidate;
            return true;
        }

        internal static bool IsLoopbackOrPrivateHost(string host)
        {
            if (string.IsNullOrWhiteSpace(host)) return false;
            var h = host.Trim().Trim('[', ']').ToLowerInvariant();
            if (h == "localhost" || h == "::1" || h.EndsWith(".local")) return true;
            IPAddress ip;
            if (IPAddress.TryParse(h, out ip) && ip.AddressFamily == AddressFamily.InterNetwork)
            {
                var s = ip.ToString();
                return s.StartsWith("127.") || IsPrivateIpv4(s);
            }
            return false;
        }

        internal static bool TryNormalizeServerOrigin(string raw, out string origin)
        {
            origin = null;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            var trimmed = raw.Trim();
            if (!trimmed.StartsWith("http://", StringComparison.OrdinalIgnoreCase) &&
                !trimmed.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                trimmed = "https://" + trimmed;
            }
            Uri uri;
            if (!Uri.TryCreate(trimmed, UriKind.Absolute, out uri)) return false;
            if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return false;
            if (string.IsNullOrEmpty(uri.Host)) return false;
            if (uri.Scheme == Uri.UriSchemeHttp && !IsLoopbackOrPrivateHost(uri.Host)) return false;
            origin = uri.GetLeftPart(UriPartial.Authority).TrimEnd('/');
            return true;
        }

        internal static bool IsAllowedMsiUrl(string candidateUrl, string expectedOrigin)
        {
            Uri cand;
            if (!Uri.TryCreate(candidateUrl, UriKind.Absolute, out cand)) return false;
            if (cand.Scheme != Uri.UriSchemeHttp && cand.Scheme != Uri.UriSchemeHttps) return false;
            if (IsSameOriginUrl(candidateUrl, expectedOrigin)) return true;
            return IsLoopbackOrPrivateHost(cand.Host);
        }

        internal static string SystemExe(string relativePath)
        {
            return System.IO.Path.Combine(Environment.SystemDirectory, relativePath);
        }

        internal static bool TryParsePairingText(string raw, out string serverOrigin, out string code)
        {
            serverOrigin = null;
            code = null;
            if (string.IsNullOrWhiteSpace(raw)) return false;
            var text = raw.Trim();
            if (text.StartsWith("yulor-connect://", StringComparison.OrdinalIgnoreCase))
            {
                Uri uri;
                if (!Uri.TryCreate(text, UriKind.Absolute, out uri)) return false;
                var query = uri.Query.TrimStart('?');
                string rawServer = null;
                string rawCode = null;
                foreach (var part in query.Split(new[] { '&' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    var eq = part.IndexOf('=');
                    if (eq <= 0) continue;
                    var k = Uri.UnescapeDataString(part.Substring(0, eq)).ToLowerInvariant();
                    var v = Uri.UnescapeDataString(part.Substring(eq + 1));
                    if (k == "server" || k == "s") rawServer = v;
                    else if (k == "code" || k == "c") rawCode = v;
                }
                if (TryNormalizeServerOrigin(rawServer, out serverOrigin) && TryNormalizeCode(rawCode, out code))
                {
                    return true;
                }
                return false;
            }
            if (TryNormalizeCode(text, out code))
            {
                return true;
            }
            return false;
        }

        internal static bool IsSameOriginUrl(string candidateUrl, string expectedOrigin)
        {
            Uri cand;
            Uri expected;
            if (!Uri.TryCreate(candidateUrl, UriKind.Absolute, out cand)) return false;
            if (!Uri.TryCreate(expectedOrigin, UriKind.Absolute, out expected)) return false;
            return string.Equals(cand.Scheme, expected.Scheme, StringComparison.OrdinalIgnoreCase) &&
                   string.Equals(cand.Host, expected.Host, StringComparison.OrdinalIgnoreCase) &&
                   cand.Port == expected.Port;
        }

        internal static bool IsAdministrator()
        {
            try
            {
                using (var identity = WindowsIdentity.GetCurrent())
                {
                    var principal = new WindowsPrincipal(identity);
                    return principal.IsInRole(WindowsBuiltInRole.Administrator);
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool IsFakeIpRange(string ip)
        {
            if (!ip.StartsWith("198.")) return false;
            var parts = ip.Split('.');
            int second;
            return parts.Length == 4 && int.TryParse(parts[1], out second) && (second == 18 || second == 19);
        }

        private static bool IsVirtualAdapter(NetworkInterface ni)
        {
            var combined = ((ni.Name ?? "") + " " + (ni.Description ?? "")).ToLowerInvariant();
            if (combined.Contains("vethernet") || combined.Contains("wsl") || combined.Contains("hyper-v") ||
                combined.Contains("vmware") || combined.Contains("vmnet") || combined.Contains("virtualbox") ||
                combined.Contains("docker") || combined.Contains("wintun") || combined.Contains("wireguard") ||
                combined.Contains("tailscale") || combined.Contains("zerotier") || combined.Contains("clash") ||
                combined.Contains("meta") || combined.Contains("mihomo") || combined.Contains("sing-box") ||
                combined.Contains("tap-windows") || combined.Contains("vpn") || combined.Contains("loopback"))
            {
                return true;
            }
            return (int)ni.NetworkInterfaceType == 53; // PropVirtual
        }

        internal static List<string> CollectLanIpv4s()
        {
            var gatewayPrivateIps = new List<string>();
            var physicalPrivateIps = new List<string>();
            var virtualPrivateIps = new List<string>();
            var otherIps = new List<string>();
            try
            {
                foreach (var ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback ||
                        ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                    var props = ni.GetIPProperties();
                    var isVirtual = IsVirtualAdapter(ni);
                    var hasIpv4Gateway = props.GatewayAddresses != null && props.GatewayAddresses.Any(g =>
                        g != null && g.Address != null &&
                        g.Address.AddressFamily == AddressFamily.InterNetwork &&
                        !IPAddress.Any.Equals(g.Address));
                    foreach (var ua in props.UnicastAddresses)
                    {
                        if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                        var ip = ua.Address.ToString();
                        if (ip.StartsWith("127.") || ip.StartsWith("169.254.") || ip == "0.0.0.0" || IsFakeIpRange(ip)) continue;
                        if (IsPrivateIpv4(ip))
                        {
                            if (!isVirtual && hasIpv4Gateway)
                            {
                                if (!gatewayPrivateIps.Contains(ip)) gatewayPrivateIps.Add(ip);
                            }
                            else if (!isVirtual)
                            {
                                if (!physicalPrivateIps.Contains(ip)) physicalPrivateIps.Add(ip);
                            }
                            else
                            {
                                if (!virtualPrivateIps.Contains(ip)) virtualPrivateIps.Add(ip);
                            }
                        }
                        else if (!isVirtual)
                        {
                            if (!otherIps.Contains(ip)) otherIps.Add(ip);
                        }
                    }
                }
            }
            catch { }
            var merged = new List<string>();
            foreach (var bucket in new[] { gatewayPrivateIps, physicalPrivateIps, virtualPrivateIps, otherIps })
            {
                foreach (var ip in bucket)
                {
                    if (!merged.Contains(ip)) merged.Add(ip);
                }
            }
            return merged.Take(8).ToList();
        }

        private static bool IsPrivateIpv4(string ip)
        {
            if (ip.StartsWith("192.168.") || ip.StartsWith("10.")) return true;
            if (ip.StartsWith("172."))
            {
                var parts = ip.Split('.');
                int second;
                if (parts.Length == 4 && int.TryParse(parts[1], out second))
                {
                    return second >= 16 && second <= 31;
                }
            }
            return false;
        }

        internal static ServiceController FindSshdService()
        {
            try
            {
                return ServiceController.GetServices()
                    .FirstOrDefault(s => string.Equals(s.ServiceName, "sshd", StringComparison.OrdinalIgnoreCase));
            }
            catch
            {
                return null;
            }
        }

        internal static int RunProcess(string fileName, string arguments, int timeoutMs, out string stdOut, out string stdErr)
        {
            var psi = new ProcessStartInfo
            {
                FileName = fileName,
                Arguments = arguments,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            using (var proc = Process.Start(psi))
            {
                var outTask = proc.StandardOutput.ReadToEndAsync();
                var errTask = proc.StandardError.ReadToEndAsync();
                if (!proc.WaitForExit(timeoutMs))
                {
                    try { proc.Kill(); } catch { }
                    stdOut = "";
                    stdErr = "Process timed out";
                    return -1;
                }
                stdOut = outTask.Result;
                stdErr = errTask.Result;
                return proc.ExitCode;
            }
        }

        internal static string ComputeSha256Hex(string filePath)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(filePath))
            {
                var hash = sha.ComputeHash(fs);
                var sb = new StringBuilder(hash.Length * 2);
                foreach (var b in hash) sb.Append(b.ToString("x2", CultureInfo.InvariantCulture));
                return sb.ToString();
            }
        }

        internal static void AssertNotReparsePoint(string path)
        {
            if (!File.Exists(path) && !Directory.Exists(path)) return;
            var attrs = File.GetAttributes(path);
            if ((attrs & FileAttributes.ReparsePoint) != 0)
            {
                throw new InvalidOperationException("Refusing symlink or junction path: " + path);
            }
        }

        internal static void WriteAuthorizedKey(string publicKey, bool isAdmin)
        {
            var trimmed = publicKey.Trim();
            if (!StrictSshPublicKeyRe.IsMatch(trimmed))
            {
                throw new InvalidOperationException("Invalid SSH public key format.");
            }
            string filePath;
            if (isAdmin)
            {
                var progData = Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData);
                var sshDir = System.IO.Path.Combine(progData, "ssh");
                AssertNotReparsePoint(sshDir);
                Directory.CreateDirectory(sshDir);
                filePath = System.IO.Path.Combine(sshDir, "administrators_authorized_keys");
            }
            else
            {
                var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
                var sshDir = System.IO.Path.Combine(home, ".ssh");
                AssertNotReparsePoint(sshDir);
                Directory.CreateDirectory(sshDir);
                filePath = System.IO.Path.Combine(sshDir, "authorized_keys");
            }

            AssertNotReparsePoint(filePath);
            var existing = File.Exists(filePath) ? File.ReadAllText(filePath, Encoding.ASCII) : "";
            var lines = existing.Split(new[] { "\r\n", "\n" }, StringSplitOptions.None)
                .Select(l => l.Trim())
                .Where(l => l.Length > 0)
                .ToList();
            if (!lines.Contains(trimmed, StringComparer.Ordinal))
            {
                var prefix = existing.Length > 0 && !existing.EndsWith("\n") ? Environment.NewLine : "";
                File.AppendAllText(filePath, prefix + trimmed + Environment.NewLine, Encoding.ASCII);
            }

            if (isAdmin)
            {
                string o, e;
                RunProcess(SystemExe("icacls.exe"), "\"" + filePath + "\" /inheritance:r /grant \"*S-1-5-32-544:F\" /grant \"*S-1-5-18:F\"", 15000, out o, out e);
            }
        }
    }

    internal sealed class StepRow
    {
        public Border Dot;
        public TextBlock Icon;
        public TextBlock Title;
        public TextBlock Detail;

        public void SetState(string state, string detailText)
        {
            Detail.Text = detailText ?? "";
            Detail.Visibility = string.IsNullOrEmpty(detailText) ? Visibility.Collapsed : Visibility.Visible;
            if (state == "running")
            {
                Dot.Background = new SolidColorBrush(Color.FromRgb(219, 234, 254));
                Icon.Text = "…";
                Icon.Foreground = new SolidColorBrush(Color.FromRgb(37, 99, 235));
            }
            else if (state == "done")
            {
                Dot.Background = new SolidColorBrush(Color.FromRgb(220, 252, 231));
                Icon.Text = "✓";
                Icon.Foreground = new SolidColorBrush(Color.FromRgb(22, 163, 74));
            }
            else if (state == "error")
            {
                Dot.Background = new SolidColorBrush(Color.FromRgb(254, 226, 226));
                Icon.Text = "!";
                Icon.Foreground = new SolidColorBrush(Color.FromRgb(220, 38, 38));
            }
            else
            {
                Dot.Background = new SolidColorBrush(Color.FromRgb(241, 245, 249));
                Icon.Text = "•";
                Icon.Foreground = new SolidColorBrush(Color.FromRgb(148, 163, 184));
            }
        }
    }

    internal sealed class MainWindow : Window
    {
        private readonly bool _zh;
        private readonly TextBox _serverBox;
        private readonly TextBox _codeBox;
        private readonly TextBlock _clipboardHint;
        private readonly Button _bindButton;
        private readonly Border _resultBanner;
        private readonly TextBlock _resultText;
        private readonly StepRow[] _steps = new StepRow[3];
        private bool _busy;
        private string _lastAutoClipboard = "";

        public MainWindow(string initialPair)
        {
            _zh = CultureInfo.CurrentUICulture.Name.StartsWith("zh", StringComparison.OrdinalIgnoreCase);
            Title = _zh ? "Yulor 设备连接助手" : "Yulor Connect";
            Width = 480;
            Height = 610;
            MinWidth = 440;
            MinHeight = 560;
            ResizeMode = ResizeMode.CanMinimize;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Background = new SolidColorBrush(Color.FromRgb(248, 250, 252));
            FontFamily = new FontFamily("Segoe UI, Microsoft YaHei UI");

            var root = new StackPanel { Margin = new Thickness(24, 22, 24, 22) };

            // Header
            var header = new DockPanel { Margin = new Thickness(0, 0, 0, 18) };
            var logoBadge = new Border
            {
                Width = 42,
                Height = 42,
                CornerRadius = new CornerRadius(12),
                Background = new SolidColorBrush(Color.FromRgb(37, 99, 235)),
                Margin = new Thickness(0, 0, 12, 0),
                Child = new TextBlock
                {
                    Text = "Y",
                    FontSize = 22,
                    FontWeight = FontWeights.Bold,
                    Foreground = Brushes.White,
                    HorizontalAlignment = HorizontalAlignment.Center,
                    VerticalAlignment = VerticalAlignment.Center,
                },
            };
            DockPanel.SetDock(logoBadge, Dock.Left);
            header.Children.Add(logoBadge);

            var titleStack = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            titleStack.Children.Add(new TextBlock
            {
                Text = _zh ? "Yulor 设备连接助手" : "Yulor Connect",
                FontSize = 18,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Color.FromRgb(15, 23, 42)),
            });
            titleStack.Children.Add(new TextBlock
            {
                Text = _zh ? "无需命令行，一键完成 SSH 配置并解锁专业版" : "Bind this Windows PC without touching a terminal",
                FontSize = 12,
                Foreground = new SolidColorBrush(Color.FromRgb(100, 116, 139)),
                Margin = new Thickness(0, 2, 0, 0),
            });
            header.Children.Add(titleStack);
            root.Children.Add(header);

            // Input card
            var inputCard = new Border
            {
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(226, 232, 240)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(16),
                Margin = new Thickness(0, 0, 0, 14),
            };
            var inputStack = new StackPanel();

            var topRow = new DockPanel { Margin = new Thickness(0, 0, 0, 6) };
            var pasteBtn = new Button
            {
                Content = _zh ? "从剪贴板识别" : "Paste from clipboard",
                FontSize = 11.5,
                Padding = new Thickness(10, 4, 10, 4),
                Background = new SolidColorBrush(Color.FromRgb(239, 246, 255)),
                Foreground = new SolidColorBrush(Color.FromRgb(37, 99, 235)),
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand,
            };
            pasteBtn.Click += (s, e) => TryImportFromClipboard(true);
            DockPanel.SetDock(pasteBtn, Dock.Right);
            topRow.Children.Add(pasteBtn);
            topRow.Children.Add(new TextBlock
            {
                Text = _zh ? "Yulor 服务地址" : "Yulor Server URL",
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Color.FromRgb(51, 65, 85)),
                VerticalAlignment = VerticalAlignment.Center,
            });
            inputStack.Children.Add(topRow);

            _serverBox = CreateInputBox("https://yulor.example.com");
            _serverBox.TextChanged += (s, e) => TrySplitPastedUri(_serverBox.Text);
            inputStack.Children.Add(_serverBox);

            inputStack.Children.Add(new TextBlock
            {
                Text = _zh ? "8 位绑定码（网页端「添加设备」处复制）" : "8-Character Pairing Code",
                FontSize = 12,
                FontWeight = FontWeights.SemiBold,
                Foreground = new SolidColorBrush(Color.FromRgb(51, 65, 85)),
                Margin = new Thickness(0, 12, 0, 6),
            });

            _codeBox = CreateInputBox("XXXX-XXXX");
            _codeBox.FontFamily = new FontFamily("Consolas, Cascadia Mono, Courier New");
            _codeBox.FontSize = 16;
            _codeBox.FontWeight = FontWeights.SemiBold;
            _codeBox.TextChanged += (s, e) => TrySplitPastedUri(_codeBox.Text);
            inputStack.Children.Add(_codeBox);

            _clipboardHint = new TextBlock
            {
                Text = _zh ? "提示：在 Yulor 网页点「复制绑定口令」后回到本窗口将自动识别。" : "Tip: Copy the pairing code in Yulor Web and this window auto-fills it.",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(100, 116, 139)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 8, 0, 0),
            };
            inputStack.Children.Add(_clipboardHint);

            inputCard.Child = inputStack;
            root.Children.Add(inputCard);

            // Steps card
            var stepsCard = new Border
            {
                Background = Brushes.White,
                BorderBrush = new SolidColorBrush(Color.FromRgb(226, 232, 240)),
                BorderThickness = new Thickness(1),
                CornerRadius = new CornerRadius(12),
                Padding = new Thickness(16, 14, 16, 14),
                Margin = new Thickness(0, 0, 0, 16),
            };
            var stepsStack = new StackPanel();
            var stepTitles = _zh
                ? new[]
                {
                    "1. 验证绑定口令并获取免密公钥",
                    "2. 启用 OpenSSH 服务并放行局域网端口",
                    "3. 写入免密公钥并回传本机信息",
                }
                : new[]
                {
                    "1. Verify pairing code & fetch SSH public key",
                    "2. Enable OpenSSH Server & firewall rule",
                    "3. Install key & report LAN address to Yulor",
                };
            for (int i = 0; i < 3; i++)
            {
                _steps[i] = CreateStepRow(stepTitles[i], i < 2);
                stepsStack.Children.Add(WrapStepRow(_steps[i], i < 2));
            }
            stepsCard.Child = stepsStack;
            root.Children.Add(stepsCard);

            // Result banner
            _resultBanner = new Border
            {
                CornerRadius = new CornerRadius(10),
                Padding = new Thickness(12, 10, 12, 10),
                Margin = new Thickness(0, 0, 0, 14),
                Visibility = Visibility.Collapsed,
            };
            _resultText = new TextBlock
            {
                FontSize = 12,
                TextWrapping = TextWrapping.Wrap,
                LineHeight = 18,
            };
            _resultBanner.Child = _resultText;
            root.Children.Add(_resultBanner);

            // Primary CTA
            _bindButton = new Button
            {
                Content = _zh ? "一键绑定此电脑" : "Bind This PC",
                Height = 44,
                FontSize = 14,
                FontWeight = FontWeights.SemiBold,
                Foreground = Brushes.White,
                Background = new SolidColorBrush(Color.FromRgb(37, 99, 235)),
                BorderThickness = new Thickness(0),
                Cursor = Cursors.Hand,
            };
            _bindButton.Click += async (s, e) => await RunBindAsync();
            root.Children.Add(_bindButton);

            Content = root;

            if (!string.IsNullOrWhiteSpace(initialPair))
            {
                TrySplitPastedUri(initialPair);
            }
            Activated += (s, e) => TryImportFromClipboard(false);
            Loaded += (s, e) =>
            {
                TryImportFromClipboard(false);
                if (!ConnectCore.IsAdministrator())
                {
                    ShowBanner(false, _zh
                        ? "当前未以管理员权限运行，请右键本程序选择「以管理员身份运行」。"
                        : "Administrator privileges are required. Right-click and choose Run as Administrator.");
                }
            };
        }

        private static TextBox CreateInputBox(string tooltip)
        {
            return new TextBox
            {
                Height = 36,
                Padding = new Thickness(10, 7, 10, 7),
                FontSize = 13,
                VerticalContentAlignment = VerticalAlignment.Center,
                BorderBrush = new SolidColorBrush(Color.FromRgb(203, 213, 225)),
                BorderThickness = new Thickness(1),
                Background = new SolidColorBrush(Color.FromRgb(248, 250, 252)),
                ToolTip = tooltip,
            };
        }

        private static StepRow CreateStepRow(string title, bool hasBottomMargin)
        {
            var icon = new TextBlock
            {
                Text = "•",
                FontSize = 12,
                FontWeight = FontWeights.Bold,
                Foreground = new SolidColorBrush(Color.FromRgb(148, 163, 184)),
                HorizontalAlignment = HorizontalAlignment.Center,
                VerticalAlignment = VerticalAlignment.Center,
            };
            var dot = new Border
            {
                Width = 22,
                Height = 22,
                CornerRadius = new CornerRadius(11),
                Background = new SolidColorBrush(Color.FromRgb(241, 245, 249)),
                Margin = new Thickness(0, 0, 10, 0),
                VerticalAlignment = VerticalAlignment.Top,
                Child = icon,
            };
            var titleBlock = new TextBlock
            {
                Text = title,
                FontSize = 12.5,
                FontWeight = FontWeights.Medium,
                Foreground = new SolidColorBrush(Color.FromRgb(30, 41, 59)),
                TextWrapping = TextWrapping.Wrap,
            };
            var detailBlock = new TextBlock
            {
                Text = "",
                FontSize = 11.5,
                Foreground = new SolidColorBrush(Color.FromRgb(100, 116, 139)),
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(0, 2, 0, 0),
                Visibility = Visibility.Collapsed,
            };
            return new StepRow { Dot = dot, Icon = icon, Title = titleBlock, Detail = detailBlock };
        }

        private static UIElement WrapStepRow(StepRow row, bool hasBottomMargin)
        {
            var panel = new DockPanel { Margin = new Thickness(0, 0, 0, hasBottomMargin ? 10 : 0) };
            DockPanel.SetDock(row.Dot, Dock.Left);
            panel.Children.Add(row.Dot);
            var textStack = new StackPanel();
            textStack.Children.Add(row.Title);
            textStack.Children.Add(row.Detail);
            panel.Children.Add(textStack);
            return panel;
        }

        private void ShowBanner(bool ok, string text)
        {
            _resultBanner.Visibility = Visibility.Visible;
            _resultBanner.Background = ok
                ? new SolidColorBrush(Color.FromRgb(240, 253, 244))
                : new SolidColorBrush(Color.FromRgb(254, 242, 242));
            _resultBanner.BorderBrush = ok
                ? new SolidColorBrush(Color.FromRgb(134, 239, 172))
                : new SolidColorBrush(Color.FromRgb(252, 165, 165));
            _resultBanner.BorderThickness = new Thickness(1);
            _resultText.Foreground = ok
                ? new SolidColorBrush(Color.FromRgb(21, 128, 61))
                : new SolidColorBrush(Color.FromRgb(185, 28, 28));
            _resultText.Text = text;
        }

        private void TrySplitPastedUri(string raw)
        {
            string server, code;
            if (!string.IsNullOrWhiteSpace(raw) &&
                raw.Trim().StartsWith("yulor-connect://", StringComparison.OrdinalIgnoreCase) &&
                ConnectCore.TryParsePairingText(raw, out server, out code))
            {
                if (!string.IsNullOrEmpty(server) && _serverBox.Text != server) _serverBox.Text = server;
                if (!string.IsNullOrEmpty(code) && _codeBox.Text != code) _codeBox.Text = code;
                _clipboardHint.Text = _zh ? "已识别绑定口令，点击下方按钮即可一键绑定。" : "Pairing link recognized. Click Bind This PC below.";
                _clipboardHint.Foreground = new SolidColorBrush(Color.FromRgb(22, 163, 74));
            }
        }

        private void TryImportFromClipboard(bool explicitClick)
        {
            if (_busy) return;
            try
            {
                if (!Clipboard.ContainsText()) return;
                var text = Clipboard.GetText();
                if (string.IsNullOrWhiteSpace(text)) return;
                if (!explicitClick && text == _lastAutoClipboard) return;
                string server, code;
                if (ConnectCore.TryParsePairingText(text, out server, out code))
                {
                    _lastAutoClipboard = text;
                    if (!string.IsNullOrEmpty(server)) _serverBox.Text = server;
                    if (!string.IsNullOrEmpty(code)) _codeBox.Text = code;
                    _clipboardHint.Text = _zh ? "已自动从剪贴板识别绑定口令，直接点下方按钮即可。" : "Imported pairing code from clipboard.";
                    _clipboardHint.Foreground = new SolidColorBrush(Color.FromRgb(22, 163, 74));
                }
                else if (explicitClick)
                {
                    _clipboardHint.Text = _zh ? "剪贴板中未发现有效绑定口令，请先在 Yulor 网页点「复制绑定口令」。" : "No Yulor pairing code found in clipboard.";
                    _clipboardHint.Foreground = new SolidColorBrush(Color.FromRgb(217, 119, 6));
                }
            }
            catch { }
        }

        private async Task RunBindAsync()
        {
            if (_busy) return;
            string serverOrigin;
            string code;
            if (!ConnectCore.TryNormalizeServerOrigin(_serverBox.Text, out serverOrigin))
            {
                ShowBanner(false, _zh ? "请先填写有效的 Yulor 服务地址，或点击「从剪贴板识别」。" : "Enter a valid Yulor Server URL first.");
                return;
            }
            if (!ConnectCore.TryNormalizeCode(_codeBox.Text, out code))
            {
                ShowBanner(false, _zh ? "绑定码格式无效，应为 8 位字符（例如 K7M9-P4Q2）。" : "Invalid 8-character pairing code.");
                return;
            }
            _serverBox.Text = serverOrigin;
            _codeBox.Text = code;

            _busy = true;
            _bindButton.IsEnabled = false;
            _bindButton.Content = _zh ? "正在配置此电脑…" : "Configuring this PC...";
            _resultBanner.Visibility = Visibility.Collapsed;
            for (int i = 0; i < 3; i++) _steps[i].SetState("idle", "");

            try
            {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
                using (var http = new HttpClient { Timeout = TimeSpan.FromSeconds(25) })
                {
                    var serializer = new JavaScriptSerializer();

                    // Step 1: Claim pairing code
                    _steps[0].SetState("running", _zh ? "正在连接 " + serverOrigin + "…" : "Connecting to " + serverOrigin + "...");
                    var claimBody = serializer.Serialize(new Dictionary<string, string> { { "code", code } });
                    var claimRes = await http.PostAsync(
                        serverOrigin + "/v1/lmc/ssh/connect/claim",
                        new StringContent(claimBody, Encoding.UTF8, "application/json"));
                    var claimText = await claimRes.Content.ReadAsStringAsync();
                    var claim = serializer.Deserialize<ClaimPayload>(claimText);
                    if (!claimRes.IsSuccessStatusCode || claim == null || string.IsNullOrWhiteSpace(claim.publicKey))
                    {
                        var errMsg = claim != null && !string.IsNullOrWhiteSpace(claim.error)
                            ? claim.error
                            : (claim != null && !string.IsNullOrWhiteSpace(claim.message)
                                ? claim.message
                                : (_zh ? "绑定码无效或已过期，请在网页端刷新后重试。" : "Invalid or expired pairing code."));
                        _steps[0].SetState("error", errMsg);
                        ShowBanner(false, errMsg);
                        return;
                    }
                    if (!ConnectCore.StrictSshPublicKeyRe.IsMatch(claim.publicKey.Trim()))
                    {
                        throw new InvalidOperationException(_zh ? "服务端返回的公钥格式校验失败。" : "Server returned an invalid SSH public key.");
                    }
                    if (!ConnectCore.IsSameOriginUrl(claim.reportUrl, serverOrigin))
                    {
                        throw new InvalidOperationException(_zh ? "回传地址域名与当前服务器不一致，已拦截。" : "Blocked mismatched report URL origin.");
                    }
                    _steps[0].SetState("done", _zh ? "已获取账号免密公钥" : "Public key verified");

                    // Step 2: Ensure OpenSSH Server + Firewall
                    _steps[1].SetState("running", _zh ? "正在检查 OpenSSH 服务状态…" : "Checking OpenSSH Server...");
                    var isAdmin = ConnectCore.IsAdministrator();
                    var sshReady = await Task.Run(() => EnsureWindowsOpenSsh(http, claim, serverOrigin, isAdmin));
                    if (!sshReady.Item1)
                    {
                        _steps[1].SetState("error", sshReady.Item2);
                        ShowBanner(false, sshReady.Item2);
                        return;
                    }
                    _steps[1].SetState("done", sshReady.Item2);

                    // Step 3: Write authorized_keys & report back to Yulor
                    _steps[2].SetState("running", _zh ? "正在写入免密公钥并回传局域网地址…" : "Writing SSH key and reporting LAN IP...");
                    await Task.Run(() => ConnectCore.WriteAuthorizedKey(claim.publicKey, isAdmin));
                    var ips = ConnectCore.CollectLanIpv4s();
                    if (ips.Count == 0)
                    {
                        throw new InvalidOperationException(_zh ? "未检测到可用局域网 IPv4 地址，请确认已接入办公/家庭网络。" : "No usable LAN IPv4 address detected.");
                    }
                    var reportPayload = new Dictionary<string, object>
                    {
                        { "username", Environment.UserName },
                        { "hostname", Environment.MachineName },
                        { "ips", ips },
                        { "os", "windows" },
                    };
                    var reportRes = await http.PostAsync(
                        claim.reportUrl,
                        new StringContent(serializer.Serialize(reportPayload), Encoding.UTF8, "application/json"));
                    if (!reportRes.IsSuccessStatusCode)
                    {
                        throw new InvalidOperationException(_zh ? "本机公钥已写入，但回传信息失败（HTTP " + (int)reportRes.StatusCode + "）。可手动填写 IP：" + ips[0] : "Key installed, but reporting failed. LAN IP: " + ips[0]);
                    }
                    _steps[2].SetState("done", Environment.UserName + "@" + ips[0]);
                    ShowBanner(true, _zh
                        ? "本机配置已完成（" + Environment.UserName + "@" + ips[0] + "）！请切回 Yulor 网页点击「立即测试并保存」，将自动连通并安装增强组件升级专业版。"
                        : "Setup complete (" + Environment.UserName + "@" + ips[0] + ")! Return to Yulor Web and click Verify & Save.");
                }
            }
            catch (Exception ex)
            {
                for (int i = 0; i < 3; i++)
                {
                    if (_steps[i].Icon.Text == "…") _steps[i].SetState("error", ex.Message);
                }
                ShowBanner(false, ex.Message);
            }
            finally
            {
                _busy = false;
                _bindButton.IsEnabled = true;
                _bindButton.Content = _zh ? "一键绑定此电脑" : "Bind This PC";
            }
        }

        private Tuple<bool, string> EnsureWindowsOpenSsh(HttpClient http, ClaimPayload claim, string serverOrigin, bool isAdmin)
        {
            var svc = ConnectCore.FindSshdService();
            if (!isAdmin && (svc == null || svc.Status != ServiceControllerStatus.Running))
            {
                return Tuple.Create(false, _zh
                    ? "OpenSSH 服务尚未运行，请右键本助手选择「以管理员身份运行」。"
                    : "OpenSSH is not running. Please run Yulor Connect as Administrator.");
            }

            var psExe = ConnectCore.SystemExe(@"WindowsPowerShell\v1.0\powershell.exe");
            var msiExec = ConnectCore.SystemExe("msiexec.exe");
            var scExe = ConnectCore.SystemExe("sc.exe");
            var netshExe = ConnectCore.SystemExe("netsh.exe");

            if (svc == null)
            {
                var installScript = @"C:\Program Files\OpenSSH\install-sshd.ps1";
                if (File.Exists(installScript))
                {
                    string o, e;
                    ConnectCore.RunProcess(psExe, "-NoProfile -ExecutionPolicy Bypass -File \"" + installScript + "\"", 60000, out o, out e);
                    svc = ConnectCore.FindSshdService();
                }
            }

            // Priority 1: Server-hosted SHA-256-verified LAN OpenSSH MSI (~3s), restricted to same origin or LAN host
            if (svc == null && !string.IsNullOrWhiteSpace(claim.localMsiUrl) &&
                ConnectCore.IsAllowedMsiUrl(claim.localMsiUrl, serverOrigin) &&
                !string.IsNullOrWhiteSpace(claim.localMsiSha256) &&
                ConnectCore.Sha256HexRe.IsMatch(claim.localMsiSha256.Trim().ToLowerInvariant()))
            {
                var expectedSha = claim.localMsiSha256.Trim().ToLowerInvariant();
                var tempMsi = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "yulor-openssh-" + Guid.NewGuid().ToString("N") + ".msi");
                try
                {
                    Dispatcher.Invoke(() => _steps[1].SetState("running", _zh ? "正在从内网极速下载并静默安装 OpenSSH…" : "Installing OpenSSH from local Yulor server..."));
                    var bytes = http.GetByteArrayAsync(claim.localMsiUrl).GetAwaiter().GetResult();
                    File.WriteAllBytes(tempMsi, bytes);
                    var actualSha = ConnectCore.ComputeSha256Hex(tempMsi);
                    if (string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
                    {
                        string o, e;
                        ConnectCore.RunProcess(msiExec, "/i \"" + tempMsi + "\" /qn /norestart", 120000, out o, out e);
                    }
                }
                catch { }
                finally
                {
                    try { if (File.Exists(tempMsi)) File.Delete(tempMsi); } catch { }
                }
                svc = ConnectCore.FindSshdService();
                if (svc == null && File.Exists(@"C:\Program Files\OpenSSH\install-sshd.ps1"))
                {
                    string o, e;
                    ConnectCore.RunProcess(psExe, "-NoProfile -ExecutionPolicy Bypass -File \"C:\\Program Files\\OpenSSH\\install-sshd.ps1\"", 60000, out o, out e);
                    svc = ConnectCore.FindSshdService();
                }
            }

            // Priority 2: Windows Optional Feature fallback
            if (svc == null)
            {
                Dispatcher.Invoke(() => _steps[1].SetState("running", _zh ? "正在通过 Windows 可选功能安装 OpenSSH（可能需要 1 分钟）…" : "Installing OpenSSH Windows capability..."));
                string o, e;
                ConnectCore.RunProcess(psExe, "-NoProfile -Command \"Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0 -ErrorAction SilentlyContinue | Out-Null\"", 180000, out o, out e);
                svc = ConnectCore.FindSshdService();
            }

            if (svc == null)
            {
                return Tuple.Create(false, _zh
                    ? "未能自动安装 OpenSSH 服务（Windows 更新受限）。请在「设置 -> 系统 -> 可选功能」添加 OpenSSH 服务器后重试。"
                    : "Could not install OpenSSH Server. Add it in Windows Optional Features and retry.");
            }

            if (isAdmin)
            {
                string o, e;
                ConnectCore.RunProcess(scExe, "config sshd start= auto", 15000, out o, out e);
                if (svc.Status != ServiceControllerStatus.Running)
                {
                    svc.Start();
                    svc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(20));
                }
                ConnectCore.RunProcess(netshExe, "advfirewall firewall show rule name=\"OpenSSH-Server-In-TCP\"", 10000, out o, out e);
                if (!o.Contains("OpenSSH-Server-In-TCP"))
                {
                    ConnectCore.RunProcess(netshExe, "advfirewall firewall add rule name=\"OpenSSH-Server-In-TCP\" dir=in action=allow protocol=TCP localport=22", 15000, out o, out e);
                }
            }
            return Tuple.Create(true, _zh ? "OpenSSH 服务运行中 · 端口 22 已就绪" : "OpenSSH Server running on port 22");
        }
    }

    public static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            if (args != null && args.Any(a => string.Equals(a, "--self-test", StringComparison.OrdinalIgnoreCase)))
            {
                string srv, code;
                var parsed = ConnectCore.TryParsePairingText("yulor-connect://pair?server=https%3A%2F%2Fyulor.example.com&code=K7M9-P4Q2", out srv, out code);
                var sameOk = ConnectCore.IsSameOriginUrl("https://yulor.example.com/v1/lmc/ssh/setup/abc/report", "https://yulor.example.com");
                var sameBad = !ConnectCore.IsSameOriginUrl("https://evil.example.net/report", "https://yulor.example.com");
                var msiGuard = ConnectCore.IsAllowedMsiUrl("https://yulor.example.com/v1/lmc/ssh/assets/openssh-win64.msi", "https://yulor.example.com")
                    && ConnectCore.IsAllowedMsiUrl("http://192.168.1.10:4193/v1/lmc/ssh/assets/openssh-win64.msi", "https://yulor.example.com")
                    && !ConnectCore.IsAllowedMsiUrl("https://evil.example.net/bad.msi", "https://yulor.example.com");
                string dummyOrigin;
                var httpGuard = ConnectCore.TryNormalizeServerOrigin("http://192.168.1.10:4193", out dummyOrigin)
                    && !ConnectCore.TryNormalizeServerOrigin("http://public.example.com", out dummyOrigin);
                var keyOk = ConnectCore.StrictSshPublicKeyRe.IsMatch("ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExampleValidPublicKeyMaterial1234567890 user@yulor");
                var keyBad = !ConnectCore.StrictSshPublicKeyRe.IsMatch("ssh-ed25519 AAAA'; calc");
                var ips = ConnectCore.CollectLanIpv4s();
                var serializer = new JavaScriptSerializer();
                var report = new Dictionary<string, object>
                {
                    { "platform", "windows" },
                    { "parsed", parsed },
                    { "server", srv },
                    { "code", code },
                    { "sameOriginGuard", sameOk && sameBad },
                    { "msiOriginGuard", msiGuard },
                    { "httpGuard", httpGuard },
                    { "keyGuard", keyOk && keyBad },
                    { "lanIpCount", ips.Count },
                    { "isAdmin", ConnectCore.IsAdministrator() },
                };
                Console.WriteLine("YULOR_CONNECT_WIN_SELFTEST=" + serializer.Serialize(report));
                return (parsed && sameOk && sameBad && msiGuard && httpGuard && keyOk && keyBad) ? 0 : 1;
            }

            string initialPair = null;
            if (args != null && args.Length > 0)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    if (args[i].StartsWith("yulor-connect://", StringComparison.OrdinalIgnoreCase))
                    {
                        initialPair = args[i];
                        break;
                    }
                    if (args[i] == "--pair" && i + 1 < args.Length)
                    {
                        initialPair = args[i + 1];
                        break;
                    }
                }
            }

            var app = new Application();
            app.Run(new MainWindow(initialPair));
            return 0;
        }
    }
}
