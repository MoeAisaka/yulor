/**
 * Persistent native desktop helper sources for Yulor Companion v1.8.0+ (Codex-parity Computer Use).
 *
 * Architecture:
 * - macOS: Zero-dependency Swift binary compiled once per source SHA-256 (`~/.yulor-companion/helpers/`)
 *   running as an `.prohibited` (no Dock icon, zero focus) NDJSON worker over stdio.
 *   Provides ~30-80ms windows/displays, CGWindow background screenshot, CGContext Set-of-Mark badges,
 *   Apple Vision `VNRecognizeTextRequest` OCR, AXUIElement inspect/action, `CGEventPostToPid`
 *   zero-cursor background click/scroll/key/type, visual diff, and click-through non-activating overlay.
 * - Windows: Long-lived PowerShell/C# NDJSON worker compiling `YulorWinHelper` ONCE per Companion
 *   lifetime (~25-90ms steady-state). Provides windows/displays, PrintWindow background screenshot,
 *   GDI+ Set-of-Mark badges, Windows.Media.Ocr (when available), UIAutomation inspect/action,
 *   PostMessage background input, SendInput hardware fallback with idle-gate/cursor-restore,
 *   visual diff, and click-through `WS_EX_NOACTIVATE` highlight overlay.
 */

export const MAC_PERSISTENT_DESKTOP_HELPER_SWIFT = String.raw`import Foundation
import AppKit
import CoreGraphics
import CoreText
import ApplicationServices
import ScreenCaptureKit
import Vision
import ImageIO
import UniformTypeIdentifiers

// Flush stdout immediately for NDJSON IPC
setbuf(stdout, nil)

final class OverlayController {
    private var window: NSWindow?
    private var hideTimer: Timer?

    func show(x: CGFloat, y: CGFloat, width: CGFloat, height: CGFloat, label: String, durationMs: Int) {
        let work = { [weak self] in
            guard let self = self else { return }
            self.hideTimer?.invalidate()
            let mainH = CGDisplayBounds(CGMainDisplayID()).height
            let nsY = mainH - (y + height)
            let pad: CGFloat = 4
            let frame = NSRect(x: x - pad, y: nsY - pad, width: max(32, width + pad * 2), height: max(32, height + pad * 2))

            let win: NSWindow
            if let existing = self.window {
                win = existing
                win.setFrame(frame, display: true)
            } else {
                win = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
                win.isOpaque = false
                win.backgroundColor = .clear
                win.hasShadow = false
                win.ignoresMouseEvents = true
                win.sharingType = .none
                win.level = .floating
                win.collectionBehavior = [.canJoinAllSpaces, .transient, .ignoresCycle, .stationary]
                self.window = win
            }

            let view = OverlayBorderView(frame: NSRect(origin: .zero, size: frame.size), label: label)
            win.contentView = view
            win.orderFrontRegardless()

            let clamped = max(300, min(10_000, durationMs))
            self.hideTimer = Timer.scheduledTimer(withTimeInterval: Double(clamped) / 1000.0, repeats: false) { [weak self] _ in
                self?.window?.orderOut(nil)
            }
        }
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }

    func hide() {
        let work = { [weak self] in
            self?.hideTimer?.invalidate()
            self?.window?.orderOut(nil)
        }
        if Thread.isMainThread { work() } else { DispatchQueue.main.async(execute: work) }
    }
}

final class OverlayBorderView: NSView {
    private let labelText: String
    init(frame: NSRect, label: String) {
        self.labelText = label
        super.init(frame: frame)
    }
    required init?(coder: NSCoder) { fatalError() }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.setFill()
        dirtyRect.fill()

        let inset = bounds.insetBy(dx: 2, dy: 2)
        let path = NSBezierPath(roundedRect: inset, xRadius: 8, yRadius: 8)
        NSColor(calibratedRed: 0.12, green: 0.56, blue: 1.0, alpha: 0.92).setStroke()
        path.lineWidth = 3.0
        path.stroke()

        if !labelText.isEmpty {
            let attrs: [NSAttributedString.Key: Any] = [
                .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
                .foregroundColor: NSColor.white,
            ]
            let attrStr = NSAttributedString(string: labelText, attributes: attrs)
            let sz = attrStr.size()
            let pillW = min(bounds.width - 12, sz.width + 14)
            let pillH = sz.height + 6
            let pillRect = NSRect(x: 8, y: bounds.height - pillH - 6, width: max(40, pillW), height: pillH)
            let pillPath = NSBezierPath(roundedRect: pillRect, xRadius: 5, yRadius: 5)
            NSColor(calibratedRed: 0.08, green: 0.45, blue: 0.92, alpha: 0.92).setFill()
            pillPath.fill()
            attrStr.draw(at: NSPoint(x: pillRect.minX + 7, y: pillRect.minY + 3))
        }
    }
}

let overlay = OverlayController()

func mainDisplayHeight() -> CGFloat {
    return CGDisplayBounds(CGMainDisplayID()).height
}

func currentCursorPos() -> [String: Int] {
    let loc = NSEvent.mouseLocation
    return ["x": Int(round(loc.x)), "y": Int(round(mainDisplayHeight() - loc.y))]
}

func getDisplays() -> [[String: Any]] {
    let mainH = mainDisplayHeight()
    let mainId = CGMainDisplayID()
    var out: [[String: Any]] = []
    for (idx, screen) in NSScreen.screens.enumerated() {
        let f = screen.frame
        let num = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
        let gx = Int(round(f.origin.x))
        let gy = Int(round(mainH - (f.origin.y + f.size.height)))
        out.append([
            "index": idx,
            "displayId": Int(num),
            "primary": num == mainId,
            "scale": Double(screen.backingScaleFactor),
            "bounds": [
                "x": gx,
                "y": gy,
                "width": Int(round(f.size.width)),
                "height": Int(round(f.size.height)),
            ],
        ])
    }
    return out
}

func listWindows() -> [[String: Any]] {
    let frontPid = Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? -1)
    let opts: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
    guard let raw = CGWindowListCopyWindowInfo(opts, kCGNullWindowID) as? [[String: Any]] else { return [] }
    var out: [[String: Any]] = []
    var markedFocused = false
    for w in raw {
        let layer = (w[kCGWindowLayer as String] as? Int) ?? -1
        if layer != 0 { continue }
        let app = (w[kCGWindowOwnerName as String] as? String) ?? ""
        if app.isEmpty { continue }
        let b = (w[kCGWindowBounds as String] as? [String: Any]) ?? [:]
        let x = Int(round((b["X"] as? Double) ?? 0))
        let y = Int(round((b["Y"] as? Double) ?? 0))
        let width = Int(round((b["Width"] as? Double) ?? 0))
        let height = Int(round((b["Height"] as? Double) ?? 0))
        if width < 20 || height < 20 { continue }
        let pid = (w[kCGWindowOwnerPID as String] as? Int) ?? 0
        let wid = (w[kCGWindowNumber as String] as? Int) ?? 0
        let title = (w[kCGWindowName as String] as? String) ?? ""
        let isFocused = (pid == frontPid && !markedFocused)
        if isFocused { markedFocused = true }
        out.append([
            "windowId": wid,
            "hwnd": wid,
            "pid": pid,
            "app": app,
            "title": title,
            "bounds": ["x": x, "y": y, "width": width, "height": height],
            "focused": isFocused,
        ])
    }
    return out
}

func findTargetWindow(hwnd: Int, pid: Int, app: String, title: String) -> [String: Any]? {
    let wins = listWindows()
    let appL = app.lowercased()
    let titleL = title.lowercased()
    for w in wins {
        let wid = (w["windowId"] as? Int) ?? 0
        let wpid = (w["pid"] as? Int) ?? 0
        let wapp = ((w["app"] as? String) ?? "").lowercased()
        let wtitle = ((w["title"] as? String) ?? "").lowercased()
        if hwnd > 0 && wid != hwnd { continue }
        if pid > 0 && wpid != pid { continue }
        if !appL.isEmpty && !wapp.contains(appL) { continue }
        if !titleL.isEmpty && !wtitle.contains(titleL) && !wapp.contains(titleL) { continue }
        return w
    }
    return nil
}

func axCopyAttr(_ el: AXUIElement, _ attr: String) -> AnyObject? {
    var val: AnyObject?
    let rc = AXUIElementCopyAttributeValue(el, attr as CFString, &val)
    return rc == .success ? val : nil
}

func axStr(_ el: AXUIElement, _ attr: String) -> String {
    guard let v = axCopyAttr(el, attr) else { return "" }
    if let s = v as? String { return s }
    if let n = v as? NSNumber { return n.stringValue }
    return ""
}

func axBool(_ el: AXUIElement, _ attr: String, defaultVal: Bool = false) -> Bool {
    guard let v = axCopyAttr(el, attr) as? NSNumber else { return defaultVal }
    return v.boolValue
}

func axBounds(_ el: AXUIElement) -> [String: Int]? {
    guard let posVal = axCopyAttr(el, kAXPositionAttribute),
          let sizeVal = axCopyAttr(el, kAXSizeAttribute) else { return nil }
    var pt = CGPoint.zero
    var sz = CGSize.zero
    guard CFGetTypeID(posVal) == AXValueGetTypeID(),
          CFGetTypeID(sizeVal) == AXValueGetTypeID() else { return nil }
    AXValueGetValue(posVal as! AXValue, .cgPoint, &pt)
    AXValueGetValue(sizeVal as! AXValue, .cgSize, &sz)
    let w = Int(round(sz.width)), h = Int(round(sz.height))
    if w <= 0 || h <= 0 { return nil }
    return ["x": Int(round(pt.x)), "y": Int(round(pt.y)), "width": w, "height": h]
}

func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    if AXUIElementCopyActionNames(el, &names) != .success { return [] }
    return Array(((names as? [String]) ?? []).prefix(8))
}

func resolveAxRoot(hwnd: Int, pid: Int, app: String, title: String) -> (AXUIElement, Int, String, String, Int)? {
    var resolvedPid = pid
    var resolvedApp = app
    var resolvedWid = hwnd
    if resolvedPid <= 0 && (hwnd > 0 || !app.isEmpty || !title.isEmpty) {
        if let w = findTargetWindow(hwnd: hwnd, pid: pid, app: app, title: title) {
            resolvedPid = (w["pid"] as? Int) ?? 0
            resolvedApp = (w["app"] as? String) ?? resolvedApp
            resolvedWid = (w["windowId"] as? Int) ?? resolvedWid
        }
    }
    if resolvedPid <= 0 {
        if let f = NSWorkspace.shared.frontmostApplication {
            resolvedPid = Int(f.processIdentifier)
            resolvedApp = f.localizedName ?? ""
        }
    }
    if resolvedPid <= 0 { return nil }
    let appEl = AXUIElementCreateApplication(pid_t(resolvedPid))
    AXUIElementSetMessagingTimeout(appEl, 0.4)
    var rootEl = appEl
    var winTitle = ""
    if let wins = axCopyAttr(appEl, kAXWindowsAttribute) as? [AXUIElement], !wins.isEmpty {
        var chosen = wins[0]
        if !title.isEmpty {
            let titleL = title.lowercased()
            for w in wins {
                if axStr(w, kAXTitleAttribute).lowercased().contains(titleL) {
                    chosen = w
                    break
                }
            }
        }
        rootEl = chosen
        winTitle = axStr(chosen, kAXTitleAttribute)
    }
    return (rootEl, resolvedPid, resolvedApp, winTitle, resolvedWid)
}

func inspectAxTree(hwnd: Int, pid: Int, app: String, title: String, maxDepth: Int, maxNodes: Int, query: String) -> [String: Any] {
    let trusted = AXIsProcessTrusted()
    guard let (rootEl, rpid, rapp, wtitle, rwid) = resolveAxRoot(hwnd: hwnd, pid: pid, app: app, title: title) else {
        return ["ok": false, "backend": "ax", "accessibilityGranted": trusted, "error": "Target window/process not found"]
    }
    let queryL = query.lowercased()
    var nodes: [[String: Any]] = []
    var queue: [(AXUIElement, Int, [Int])] = [(rootEl, 0, [])]
    var scanned = 0
    let maxScan = max(maxNodes * 4, 400)
    var truncated = false
    let deadline = Date().addingTimeInterval(2.0)

    while !queue.isEmpty {
        if nodes.count >= maxNodes || scanned >= maxScan || Date() > deadline {
            truncated = true
            break
        }
        let (el, depth, path) = queue.removeFirst()
        scanned += 1
        let role = axStr(el, kAXRoleAttribute)
        let subrole = axStr(el, kAXSubroleAttribute)
        let t = axStr(el, kAXTitleAttribute)
        let desc = axStr(el, kAXDescriptionAttribute)
        let name = !t.isEmpty ? t : desc
        let enabled = axBool(el, kAXEnabledAttribute, defaultVal: true)
        let focused = axBool(el, kAXFocusedAttribute, defaultVal: false)
        let isPwd = subrole == "AXSecureTextField"
        let rawVal = isPwd ? "" : axStr(el, kAXValueAttribute)
        let acts = axActions(el)
        let bounds = axBounds(el)

        let matches = queryL.isEmpty
            || name.lowercased().contains(queryL)
            || role.lowercased().contains(queryL)
            || subrole.lowercased().contains(queryL)
            || rawVal.lowercased().contains(queryL)

        if matches && (depth == 0 || !name.isEmpty || !acts.isEmpty || !rawVal.isEmpty) {
            var item: [String: Any] = [
                "index": nodes.count,
                "depth": depth,
                "path": path,
                "controlType": role,
                "name": String(name.prefix(160)),
                "enabled": enabled,
                "focused": focused,
                "patterns": acts,
            ]
            if !subrole.isEmpty { item["subrole"] = subrole }
            if let b = bounds { item["bounds"] = b }
            if !rawVal.isEmpty { item["value"] = String(rawVal.prefix(160)) }
            if isPwd { item["isPassword"] = true }
            nodes.append(item)
        }
        if depth < maxDepth {
            if let kids = axCopyAttr(el, kAXChildrenAttribute) as? [AXUIElement] {
                for (ci, ch) in kids.prefix(60).enumerated() {
                    queue.append((ch, depth + 1, path + [ci]))
                }
            }
        }
    }
    return [
        "ok": true,
        "backend": "ax",
        "accessibilityGranted": trusted,
        "window": ["windowId": rwid, "hwnd": rwid, "pid": rpid, "app": rapp, "title": wtitle],
        "count": nodes.count,
        "truncated": truncated,
        "nodes": nodes,
    ]
}

func recognizeOcr(cgImage: CGImage, originX: CGFloat, originY: CGFloat, logicalW: CGFloat, logicalH: CGFloat, query: String) -> [[String: Any]] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.recognitionLanguages = ["zh-Hans", "en-US", "zh-Hant"]
    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return []
    }
    guard let results = request.results else { return [] }
    let qL = query.lowercased()
    var out: [[String: Any]] = []
    for obs in results {
        guard let top = obs.topCandidates(1).first else { continue }
        let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { continue }
        if !qL.isEmpty && !text.lowercased().contains(qL) { continue }
        let bb = obs.boundingBox
        // Vision boundingBox is normalized with bottom-left origin -> convert to top-left logical screen points
        let lx = originX + bb.origin.x * logicalW
        let ly = originY + (1.0 - bb.origin.y - bb.size.height) * logicalH
        let lw = bb.size.width * logicalW
        let lh = bb.size.height * logicalH
        if lw < 4 || lh < 4 { continue }
        out.append([
            "text": String(text.prefix(160)),
            "confidence": Double(round(top.confidence * 1000) / 1000),
            "bounds": [
                "x": Int(round(lx)),
                "y": Int(round(ly)),
                "width": Int(round(lw)),
                "height": Int(round(lh)),
            ],
        ])
        if out.count >= 120 { break }
    }
    return out
}

@available(macOS 14.0, *)
func captureWindowViaSCK(windowId: Int) -> CGImage? {
    var result: CGImage? = nil
    let sem = DispatchSemaphore(value: 0)
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { content, _ in
        guard let content = content,
              let scWin = content.windows.first(where: { Int($0.windowID) == windowId }) else {
            sem.signal()
            return
        }
        let filter = SCContentFilter(desktopIndependentWindow: scWin)
        let cfg = SCStreamConfiguration()
        cfg.showsCursor = false
        let scale = max(1, Int(NSScreen.main?.backingScaleFactor ?? 2))
        cfg.width = max(16, Int(scWin.frame.width) * scale)
        cfg.height = max(16, Int(scWin.frame.height) * scale)
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { cg, _ in
            result = cg
            sem.signal()
        }
    }
    _ = sem.wait(timeout: .now() + .seconds(5))
    return result
}

@available(macOS 14.0, *)
func captureRectViaSCK(rect: CGRect) -> CGImage? {
    var result: CGImage? = nil
    let sem = DispatchSemaphore(value: 0)
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, _ in
        guard let content = content, !content.displays.isEmpty else {
            sem.signal()
            return
        }
        let targetDisplay = content.displays.first(where: { $0.frame.intersects(rect) }) ?? content.displays[0]
        let filter = SCContentFilter(display: targetDisplay, excludingWindows: [])
        let cfg = SCStreamConfiguration()
        cfg.showsCursor = false
        let relRect = CGRect(
            x: max(0, rect.origin.x - targetDisplay.frame.origin.x),
            y: max(0, rect.origin.y - targetDisplay.frame.origin.y),
            width: min(rect.size.width, targetDisplay.frame.size.width),
            height: min(rect.size.height, targetDisplay.frame.size.height)
        )
        cfg.sourceRect = relRect
        let scale = max(1, Int(NSScreen.main?.backingScaleFactor ?? 2))
        cfg.width = max(16, Int(relRect.width) * scale)
        cfg.height = max(16, Int(relRect.height) * scale)
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg) { cg, _ in
            result = cg
            sem.signal()
        }
    }
    _ = sem.wait(timeout: .now() + .seconds(5))
    return result
}

func captureViaScreencaptureCli(windowId: Int?, rect: CGRect?) -> CGImage? {
    let tmpPath = NSTemporaryDirectory() + "yulor-cap-\(UUID().uuidString).png"
    defer { try? FileManager.default.removeItem(atPath: tmpPath) }
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    var args = ["-x", "-t", "png"]
    if let wid = windowId, wid > 0 {
        args.append(contentsOf: ["-l", String(wid), "-o"])
    } else if let r = rect {
        args.append(contentsOf: ["-R", "\(Int(round(r.origin.x))),\(Int(round(r.origin.y))),\(max(16, Int(round(r.size.width)))),\(max(16, Int(round(r.size.height))))"])
    }
    args.append(tmpPath)
    proc.arguments = args
    proc.standardOutput = Pipe()
    proc.standardError = Pipe()
    let doneSem = DispatchSemaphore(value: 0)
    proc.terminationHandler = { _ in doneSem.signal() }
    do {
        try proc.run()
        if doneSem.wait(timeout: .now() + .seconds(5)) == .timedOut {
            proc.terminate()
            return nil
        }
    } catch {
        return nil
    }
    guard proc.terminationStatus == 0,
          let data = try? Data(contentsOf: URL(fileURLWithPath: tmpPath)),
          let src = CGImageSourceCreateWithData(data as CFData, nil),
          let cg = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
        return nil
    }
    return cg
}

func captureRawCGImage(hwnd: Int, pid: Int, app: String, title: String, region: [String: Int]?, background: Bool) -> (CGImage?, [String: Any]) {
    var meta: [String: Any] = ["captureMode": "screen"]
    var matchedWin: [String: Any]? = nil
    if region == nil && (hwnd > 0 || pid > 0 || !app.isEmpty || !title.isEmpty) {
        matchedWin = findTargetWindow(hwnd: hwnd, pid: pid, app: app, title: title)
    }

    if let w = matchedWin, background, let wid = w["windowId"] as? Int, wid > 0 {
        var img: CGImage? = nil
        var mode = "sck_window"
        if #available(macOS 14.0, *) {
            img = captureWindowViaSCK(windowId: wid)
        }
        if img == nil {
            img = captureViaScreencaptureCli(windowId: wid, rect: nil)
            mode = "screencapture_window"
        }
        if let cg = img, cg.width >= 16, cg.height >= 16 {
            let b = (w["bounds"] as? [String: Int]) ?? ["x": 0, "y": 0, "width": cg.width, "height": cg.height]
            meta["captureMode"] = mode
            meta["windowId"] = wid
            meta["hwnd"] = wid
            meta["pid"] = w["pid"] ?? 0
            meta["virtualLeft"] = b["x"] ?? 0
            meta["virtualTop"] = b["y"] ?? 0
            meta["nativeWidth"] = b["width"] ?? cg.width
            meta["nativeHeight"] = b["height"] ?? cg.height
            return (cg, meta)
        }
        meta["backgroundFallback"] = true
    }

    var capRect: CGRect
    if let r = region {
        capRect = CGRect(x: r["x"] ?? 0, y: r["y"] ?? 0, width: r["width"] ?? 100, height: r["height"] ?? 100)
    } else if let w = matchedWin, let b = w["bounds"] as? [String: Int] {
        capRect = CGRect(x: b["x"] ?? 0, y: b["y"] ?? 0, width: b["width"] ?? 100, height: b["height"] ?? 100)
        meta["windowId"] = w["windowId"] ?? 0
        meta["hwnd"] = w["windowId"] ?? 0
        meta["pid"] = w["pid"] ?? 0
    } else {
        capRect = CGDisplayBounds(CGMainDisplayID())
    }
    var cg: CGImage? = nil
    if #available(macOS 14.0, *) {
        cg = captureRectViaSCK(rect: capRect)
    }
    if cg == nil {
        cg = captureViaScreencaptureCli(windowId: nil, rect: capRect)
    }
    meta["virtualLeft"] = Int(round(capRect.origin.x))
    meta["virtualTop"] = Int(round(capRect.origin.y))
    meta["nativeWidth"] = Int(round(capRect.size.width))
    meta["nativeHeight"] = Int(round(capRect.size.height))
    return (cg, meta)
}

func drawAnnotationsAndResize(
    cg: CGImage,
    maxWidth: Int,
    virtualLeft: CGFloat,
    virtualTop: CGFloat,
    nativeWidth: CGFloat,
    nativeHeight: CGFloat,
    marks: [[String: Any]]
) -> CGImage {
    let srcW = cg.width
    let srcH = cg.height
    var dstW = srcW
    var dstH = srcH
    if maxWidth > 0 && srcW > maxWidth {
        dstW = maxWidth
        dstH = max(1, Int(round(Double(srcH) * (Double(maxWidth) / Double(srcW)))))
    }
    if dstW == srcW && dstH == srcH && marks.isEmpty {
        return cg
    }
    let cs = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: dstW,
        height: dstH,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return cg }
    ctx.interpolationQuality = .high
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: dstW, height: dstH))

    if !marks.isEmpty && nativeWidth > 0 && nativeHeight > 0 {
        let sx = CGFloat(dstW) / nativeWidth
        let sy = CGFloat(dstH) / nativeHeight
        let ctFont = CTFontCreateWithName("Helvetica-Bold" as CFString, 11.0, nil)
        let whiteColor = CGColor(red: 1.0, green: 1.0, blue: 1.0, alpha: 1.0)
        let blueColor = CGColor(red: 0.12, green: 0.56, blue: 1.0, alpha: 0.92)
        let orangeColor = CGColor(red: 0.95, green: 0.45, blue: 0.08, alpha: 0.92)
        ctx.textMatrix = .identity
        for m in marks {
            guard let num = m["mark"] as? Int, let b = m["bounds"] as? [String: Int] else { continue }
            let rx = (CGFloat(b["x"] ?? 0) - virtualLeft) * sx
            let ryTop = (CGFloat(b["y"] ?? 0) - virtualTop) * sy
            let rw = CGFloat(b["width"] ?? 0) * sx
            let rh = CGFloat(b["height"] ?? 0) * sy
            if rw < 4 || rh < 4 || rx + rw < 0 || ryTop + rh < 0 || rx > CGFloat(dstW) || ryTop > CGFloat(dstH) { continue }
            let ry = CGFloat(dstH) - ryTop - rh
            let rect = CGRect(x: rx, y: ry, width: rw, height: rh)
            let isOcr = (m["source"] as? String) == "ocr"
            let strokeColor = isOcr ? orangeColor : blueColor
            ctx.setStrokeColor(strokeColor)
            ctx.setLineWidth(1.5)
            ctx.stroke(rect)

            let tag = "\(num)"
            let attrs: [CFString: Any] = [
                kCTFontAttributeName: ctFont,
                kCTForegroundColorAttributeName: whiteColor,
            ]
            let cfAttr = CFAttributedStringCreate(nil, tag as CFString, attrs as CFDictionary)!
            let line = CTLineCreateWithAttributedString(cfAttr)
            let bounds = CTLineGetBoundsWithOptions(line, .useGlyphPathBounds)
            let tw = max(6.0, ceil(bounds.width))
            let th = max(10.0, ceil(bounds.height))
            let bw = max(16.0, tw + 6.0)
            let bh = th + 4.0
            let bx = max(0, min(CGFloat(dstW) - bw, rx))
            let by = max(0, min(CGFloat(dstH) - bh, ry + rh - bh))
            let badgeRect = CGRect(x: bx, y: by, width: bw, height: bh)
            ctx.setFillColor(strokeColor)
            ctx.fill(badgeRect)
            ctx.textPosition = CGPoint(x: bx + (bw - tw) / 2.0, y: by + 2.5)
            CTLineDraw(line, ctx)
        }
    }
    return ctx.makeImage() ?? cg
}

func sampleImageGrid(_ cg: CGImage) -> [UInt8] {
    let gw = 24, gh = 24
    var pixels = [UInt8](repeating: 0, count: gw * gh * 4)
    let cs = CGColorSpaceCreateDeviceRGB()
    if let ctx = CGContext(data: &pixels, width: gw, height: gh, bitsPerComponent: 8, bytesPerRow: gw * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
        ctx.interpolationQuality = .low
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: gw, height: gh))
    }
    return pixels
}

func computeGridDiffPct(_ a: [UInt8], _ b: [UInt8]) -> Double {
    guard a.count == b.count && !a.isEmpty else { return 0 }
    let count = a.count / 4
    var changed = 0
    for i in 0..<count {
        let idx = i * 4
        let dr = abs(Int(a[idx]) - Int(b[idx]))
        let dg = abs(Int(a[idx + 1]) - Int(b[idx + 1]))
        let db = abs(Int(a[idx + 2]) - Int(b[idx + 2]))
        if dr + dg + db > 24 { changed += 1 }
    }
    return Double(round(Double(changed) * 10000.0 / Double(count)) / 100.0)
}

func encodeCGImage(_ cg: CGImage, format: String, quality: Int) -> Data? {
    let data = NSMutableData()
    let uti: CFString = (format == "png") ? (UTType.png.identifier as CFString) : (UTType.jpeg.identifier as CFString)
    guard let dest = CGImageDestinationCreateWithData(data, uti, 1, nil) else { return nil }
    let opts: [CFString: Any] = (format == "png") ? [:] : [kCGImageDestinationLossyCompressionQuality: Double(quality) / 100.0]
    CGImageDestinationAddImage(dest, cg, opts as CFDictionary)
    guard CGImageDestinationFinalize(dest) else { return nil }
    return data as Data
}

let macKeyCodes: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12,
    "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23,
    "=": 24, "+": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31, "u": 32, "[": 33,
    "i": 34, "p": 35, "enter": 36, "return": 36, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "tab": 48, "space": 49, "\u{60}": 50, "grave": 50, "backspace": 51,
    "escape": 53, "esc": 53, "cmd": 55, "win": 55, "shift": 56, "alt": 58, "ctrl": 59,
    "home": 115, "pageup": 116, "delete": 117, "end": 119, "pagedown": 121,
    "left": 123, "right": 124, "down": 125, "up": 126,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
]

func postPidMouseClick(pid: Int, windowId: Int, x: Double, y: Double, button: String, doubleClick: Bool) -> Bool {
    let pt = CGPoint(x: x, y: y)
    let (dnType, upType, btn): (CGEventType, CGEventType, CGMouseButton) = {
        if button == "right" { return (.rightMouseDown, .rightMouseUp, .right) }
        if button == "middle" { return (.otherMouseDown, .otherMouseUp, .center) }
        return (.leftMouseDown, .leftMouseUp, .left)
    }()
    let clicks = doubleClick ? 2 : 1
    for c in 1...clicks {
        guard let dn = CGEvent(mouseEventSource: nil, mouseType: dnType, mouseCursorPosition: pt, mouseButton: btn),
              let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: pt, mouseButton: btn) else {
            return false
        }
        dn.setIntegerValueField(.mouseEventClickState, value: Int64(c))
        up.setIntegerValueField(.mouseEventClickState, value: Int64(c))
        if windowId > 0 {
            if let f = CGEventField(rawValue: 91) {
                dn.setIntegerValueField(f, value: Int64(windowId))
                up.setIntegerValueField(f, value: Int64(windowId))
            }
        }
        dn.postToPid(pid_t(pid))
        usleep(18_000)
        up.postToPid(pid_t(pid))
        if c < clicks { usleep(35_000) }
    }
    return true
}

func postPidScroll(pid: Int, x: Double, y: Double, direction: String, amount: Int) -> Bool {
    let delta = Int32(max(1, min(30, amount)) * 3)
    var dy: Int32 = 0
    var dx: Int32 = 0
    switch direction {
    case "up": dy = delta
    case "down": dy = -delta
    case "left": dx = delta
    case "right": dx = -delta
    default: dy = -delta
    }
    guard let ev = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) else {
        return false
    }
    ev.location = CGPoint(x: x, y: y)
    ev.postToPid(pid_t(pid))
    return true
}

func postPidKeys(pid: Int, keys: [String]) -> Int {
    var mods: CGEventFlags = []
    var mainKeys: [CGKeyCode] = []
    for raw in keys {
        let k = raw.lowercased()
        if k == "cmd" || k == "meta" || k == "win" { mods.insert(.maskCommand); continue }
        if k == "ctrl" || k == "control" { mods.insert(.maskControl); continue }
        if k == "alt" || k == "option" { mods.insert(.maskAlternate); continue }
        if k == "shift" { mods.insert(.maskShift); continue }
        if let code = macKeyCodes[k] { mainKeys.append(code) }
    }
    var sent = 0
    for code in mainKeys {
        if let dn = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
           let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
            if !mods.isEmpty { dn.flags = mods; up.flags = mods }
            dn.postToPid(pid_t(pid))
            usleep(12_000)
            up.postToPid(pid_t(pid))
            sent += 1
        }
    }
    return sent
}

func postPidText(pid: Int, text: String) -> Int {
    let units = Array(text.utf16)
    var offset = 0
    while offset < units.count {
        let end = min(units.count, offset + 16)
        var slice = Array(units[offset..<end])
        if let dn = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
           let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) {
            dn.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
            up.keyboardSetUnicodeString(stringLength: slice.count, unicodeString: &slice)
            dn.postToPid(pid_t(pid))
            up.postToPid(pid_t(pid))
        }
        offset = end
    }
    return text.count
}

func handleCommand(_ req: [String: Any]) -> [String: Any] {
    let cmd = (req["cmd"] as? String) ?? ""
    switch cmd {
    case "ping":
        return ["ok": true, "helper": "mac_swift", "accessibilityGranted": AXIsProcessTrusted(), "pid": Int(ProcessInfo.processInfo.processIdentifier)]

    case "displays":
        let d = getDisplays()
        return ["ok": true, "count": d.count, "displays": d]

    case "windows":
        let wins = listWindows()
        return ["ok": true, "count": wins.count, "windows": wins]

    case "user_input_state":
        let events: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]
        var minSec = 1e9
        for e in events {
            let s = CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: e)
            if s.isFinite && s >= 0 && s < minSec { minSec = s }
        }
        let idleMs = Int(round((minSec > 1e8 ? 999_999.0 : minSec) * 1000.0))
        return ["ok": true, "idleMs": idleMs, "cursor": currentCursorPos()]

    case "overlay_show":
        let x = (req["x"] as? Double) ?? Double((req["x"] as? Int) ?? 0)
        let y = (req["y"] as? Double) ?? Double((req["y"] as? Int) ?? 0)
        let w = (req["width"] as? Double) ?? Double((req["width"] as? Int) ?? 200)
        let h = (req["height"] as? Double) ?? Double((req["height"] as? Int) ?? 120)
        let label = (req["label"] as? String) ?? "Yulor 后台操作中"
        let durationMs = (req["durationMs"] as? Int) ?? 1800
        overlay.show(x: CGFloat(x), y: CGFloat(y), width: CGFloat(w), height: CGFloat(h), label: label, durationMs: durationMs)
        return ["ok": true]

    case "overlay_hide":
        overlay.hide()
        return ["ok": true]

    case "screenshot":
        let format = ((req["format"] as? String) == "png") ? "png" : "jpeg"
        let quality = max(50, min(95, (req["quality"] as? Int) ?? 85))
        let fullRes = (req["fullResolution"] as? Bool) ?? false
        let maxWidth = fullRes ? 0 : max(640, min(3840, (req["maxWidth"] as? Int) ?? 1600))
        let background = (req["background"] as? Bool) ?? true
        let annotate = (req["annotate"] as? Bool) ?? false
        let includeOcr = (req["includeOcr"] as? Bool) ?? false
        let hwnd = (req["hwnd"] as? Int) ?? (req["windowId"] as? Int) ?? 0
        let pid = (req["pid"] as? Int) ?? 0
        let app = (req["app"] as? String) ?? ""
        let title = (req["windowTitle"] as? String) ?? ""
        let region = req["region"] as? [String: Int]

        let (rawCg, metaIn) = captureRawCGImage(hwnd: hwnd, pid: pid, app: app, title: title, region: region, background: background)
        guard let cg = rawCg else {
            return ["ok": false, "error": "macOS screen/window capture failed (grant Screen Recording permission in System Settings -> Privacy & Security -> Screen Recording)."]
        }
        var meta = metaIn
        let vLeft = CGFloat((meta["virtualLeft"] as? Int) ?? 0)
        let vTop = CGFloat((meta["virtualTop"] as? Int) ?? 0)
        let nW = CGFloat((meta["nativeWidth"] as? Int) ?? cg.width)
        let nH = CGFloat((meta["nativeHeight"] as? Int) ?? cg.height)

        var marks: [[String: Any]] = []
        var ocrBlocks: [[String: Any]] = []
        if annotate {
            let axRes = inspectAxTree(hwnd: (meta["windowId"] as? Int) ?? hwnd, pid: (meta["pid"] as? Int) ?? pid, app: app, title: title, maxDepth: 6, maxNodes: 80, query: "")
            if let nodes = axRes["nodes"] as? [[String: Any]] {
                for n in nodes {
                    guard let b = n["bounds"] as? [String: Int] else { continue }
                    let acts = (n["patterns"] as? [String]) ?? []
                    let role = (n["controlType"] as? String) ?? ""
                    let nm = (n["name"] as? String) ?? ""
                    let interactive = !acts.isEmpty || role.contains("Button") || role.contains("TextField") || role.contains("MenuItem") || role.contains("CheckBox") || role.contains("RadioButton") || role.contains("PopUp") || role.contains("Link") || role.contains("Tab")
                    if !interactive && nm.isEmpty { continue }
                    if (b["width"] ?? 0) < 6 || (b["height"] ?? 0) < 6 { continue }
                    marks.append([
                        "mark": marks.count + 1,
                        "source": "ax",
                        "name": nm,
                        "controlType": role,
                        "path": n["path"] ?? [],
                        "patterns": acts,
                        "bounds": b,
                    ])
                    if marks.count >= 60 { break }
                }
            }
        }
        if includeOcr || (annotate && marks.count < 8) {
            ocrBlocks = recognizeOcr(cgImage: cg, originX: vLeft, originY: vTop, logicalW: nW, logicalH: nH, query: "")
            if annotate {
                for blk in ocrBlocks {
                    if marks.count >= 80 { break }
                    guard let b = blk["bounds"] as? [String: Int] else { continue }
                    marks.append([
                        "mark": marks.count + 1,
                        "source": "ocr",
                        "name": blk["text"] ?? "",
                        "controlType": "OCRText",
                        "bounds": b,
                    ])
                }
            }
        }

        let finalCg = drawAnnotationsAndResize(cg: cg, maxWidth: maxWidth, virtualLeft: vLeft, virtualTop: vTop, nativeWidth: nW, nativeHeight: nH, marks: marks)
        guard let encoded = encodeCGImage(finalCg, format: format, quality: quality) else {
            return ["ok": false, "error": "Failed to encode macOS screenshot"]
        }
        let grid = sampleImageGrid(cg)
        meta["ok"] = true
        meta["helper"] = "mac_swift"
        meta["format"] = format
        meta["mime"] = format == "png" ? "image/png" : "image/jpeg"
        meta["bytes"] = encoded.count
        meta["imageWidth"] = finalCg.width
        meta["imageHeight"] = finalCg.height
        meta["scaleX"] = Double(round((Double(nW) / Double(max(1, finalCg.width))) * 10000) / 10000)
        meta["scaleY"] = Double(round((Double(nH) / Double(max(1, finalCg.height))) * 10000) / 10000)
        meta["cursor"] = currentCursorPos()
        meta["base64"] = encoded.base64EncodedString()
        meta["gridHash"] = Data(grid).base64EncodedString()
        if annotate { meta["marks"] = marks; meta["markCount"] = marks.count }
        if includeOcr { meta["ocr"] = ocrBlocks; meta["ocrCount"] = ocrBlocks.count }
        return meta

    case "ocr":
        let hwnd = (req["hwnd"] as? Int) ?? (req["windowId"] as? Int) ?? 0
        let pid = (req["pid"] as? Int) ?? 0
        let app = (req["app"] as? String) ?? ""
        let title = (req["windowTitle"] as? String) ?? ""
        let query = (req["query"] as? String) ?? ""
        let region = req["region"] as? [String: Int]
        let background = (req["background"] as? Bool) ?? true
        let (rawCg, meta) = captureRawCGImage(hwnd: hwnd, pid: pid, app: app, title: title, region: region, background: background)
        guard let cg = rawCg else {
            return ["ok": false, "backend": "apple_vision", "error": "Capture failed for OCR"]
        }
        let vLeft = CGFloat((meta["virtualLeft"] as? Int) ?? 0)
        let vTop = CGFloat((meta["virtualTop"] as? Int) ?? 0)
        let nW = CGFloat((meta["nativeWidth"] as? Int) ?? cg.width)
        let nH = CGFloat((meta["nativeHeight"] as? Int) ?? cg.height)
        let blocks = recognizeOcr(cgImage: cg, originX: vLeft, originY: vTop, logicalW: nW, logicalH: nH, query: query)
        return [
            "ok": true,
            "backend": "apple_vision",
            "zeroFocus": true,
            "count": blocks.count,
            "windowId": meta["windowId"] ?? 0,
            "pid": meta["pid"] ?? 0,
            "blocks": blocks,
        ]

    case "ui_inspect":
        return inspectAxTree(
            hwnd: (req["hwnd"] as? Int) ?? (req["windowId"] as? Int) ?? 0,
            pid: (req["pid"] as? Int) ?? 0,
            app: (req["app"] as? String) ?? "",
            title: (req["windowTitle"] as? String) ?? "",
            maxDepth: max(1, min(10, (req["maxDepth"] as? Int) ?? 6)),
            maxNodes: max(10, min(250, (req["maxNodes"] as? Int) ?? 120)),
            query: (req["query"] as? String) ?? ""
        )

    case "ui_action":
        let op = ((req["op"] as? String) ?? "invoke").lowercased()
        let hwnd = (req["hwnd"] as? Int) ?? (req["windowId"] as? Int) ?? 0
        let pid = (req["pid"] as? Int) ?? 0
        let app = (req["app"] as? String) ?? ""
        let title = (req["windowTitle"] as? String) ?? ""
        let trusted = AXIsProcessTrusted()

        if op == "post_click" || op == "post_scroll" || op == "post_key" || op == "post_type" {
            let win = findTargetWindow(hwnd: hwnd, pid: pid, app: app, title: title)
            let rpid = (win?["pid"] as? Int) ?? (pid > 0 ? pid : Int(NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0))
            let rwid = (win?["windowId"] as? Int) ?? hwnd
            guard rpid > 0 else {
                return ["ok": false, "backend": "cgevent_pid", "error": "Target process not found"]
            }
            if op == "post_click" {
                guard let x = (req["x"] as? Double) ?? (req["x"] as? Int).map(Double.init),
                      let y = (req["y"] as? Double) ?? (req["y"] as? Int).map(Double.init) else {
                    return ["ok": false, "backend": "cgevent_pid", "error": "post_click requires x and y"]
                }
                let button = (req["button"] as? String) ?? "left"
                let dbl = (req["doubleClick"] as? Bool) ?? false
                let ok = postPidMouseClick(pid: rpid, windowId: rwid, x: x, y: y, button: button, doubleClick: dbl)
                return ["ok": ok, "backend": "cgevent_pid", "op": op, "pid": rpid, "windowId": rwid, "x": Int(round(x)), "y": Int(round(y)), "zeroFocus": true, "accessibilityGranted": trusted]
            }
            if op == "post_scroll" {
                let b = (win?["bounds"] as? [String: Int])
                let defX = b != nil ? Double((b!["x"] ?? 0) + (b!["width"] ?? 0) / 2) : 0
                let defY = b != nil ? Double((b!["y"] ?? 0) + (b!["height"] ?? 0) / 2) : 0
                let x = (req["x"] as? Double) ?? (req["x"] as? Int).map(Double.init) ?? defX
                let y = (req["y"] as? Double) ?? (req["y"] as? Int).map(Double.init) ?? defY
                let dir = (req["direction"] as? String) ?? "down"
                let amount = (req["amount"] as? Int) ?? 3
                let ok = postPidScroll(pid: rpid, x: x, y: y, direction: dir, amount: amount)
                return ["ok": ok, "backend": "cgevent_pid", "op": op, "pid": rpid, "direction": dir, "amount": amount, "zeroFocus": true]
            }
            if op == "post_type" {
                let text = (req["text"] as? String) ?? ""
                let n = postPidText(pid: rpid, text: text)
                return ["ok": n > 0, "backend": "cgevent_pid", "op": op, "pid": rpid, "length": n, "zeroFocus": true]
            }
            let keys = (req["keys"] as? [String]) ?? []
            let sent = postPidKeys(pid: rpid, keys: keys)
            return ["ok": sent > 0, "backend": "cgevent_pid", "op": op, "pid": rpid, "sent": sent, "zeroFocus": true]
        }

        guard let (rootEl, rpid, _, _, rwid) = resolveAxRoot(hwnd: hwnd, pid: pid, app: app, title: title) else {
            return ["ok": false, "backend": "ax", "accessibilityGranted": trusted, "error": "Target window/process not found"]
        }
        let pathArr = req["path"] as? [Int]
        let nameQ = ((req["name"] as? String) ?? "").lowercased()
        let roleQ = ((req["controlType"] as? String) ?? "").lowercased()
        let wantIdx = max(0, (req["index"] as? Int) ?? 0)
        var targetEl: AXUIElement? = nil

        if let p = pathArr {
            var cur = rootEl
            var okPath = true
            for idx in p {
                guard let kids = axCopyAttr(cur, kAXChildrenAttribute) as? [AXUIElement], idx >= 0, idx < kids.count else {
                    okPath = false; break
                }
                cur = kids[idx]
            }
            if okPath { targetEl = cur }
        } else if !nameQ.isEmpty || !roleQ.isEmpty {
            var q: [AXUIElement] = [rootEl]
            var scanned = 0, matched = 0
            while !q.isEmpty && scanned < 800 {
                let cur = q.removeFirst(); scanned += 1
                let rn = axStr(cur, kAXTitleAttribute).lowercased()
                let rd = axStr(cur, kAXDescriptionAttribute).lowercased()
                let rr = axStr(cur, kAXRoleAttribute).lowercased()
                let rs = axStr(cur, kAXSubroleAttribute).lowercased()
                let okN = nameQ.isEmpty || rn.contains(nameQ) || rd.contains(nameQ)
                let okR = roleQ.isEmpty || rr == roleQ || rr.contains(roleQ) || rs.contains(roleQ)
                if okN && okR {
                    if matched == wantIdx { targetEl = cur; break }
                    matched += 1
                }
                if let kids = axCopyAttr(cur, kAXChildrenAttribute) as? [AXUIElement] {
                    q.append(contentsOf: kids.prefix(60))
                }
            }
        } else {
            targetEl = rootEl
        }

        guard let el = targetEl else {
            return ["ok": false, "backend": "ax", "accessibilityGranted": trusted, "error": "Matching AX UI element not found"]
        }

        let allowPost = (req["allowPostMessage"] as? Bool) ?? false
        if op == "invoke" || op == "click" || op == "toggle" {
            let rc = AXUIElementPerformAction(el, kAXPressAction as CFString)
            if rc == .success {
                return ["ok": true, "backend": "ax", "op": op, "action": "AXPress", "accessibilityGranted": trusted, "zeroFocus": true]
            }
            if allowPost, let b = axBounds(el) {
                let cx = Double((b["x"] ?? 0) + (b["width"] ?? 0) / 2)
                let cy = Double((b["y"] ?? 0) + (b["height"] ?? 0) / 2)
                let ok = postPidMouseClick(pid: rpid, windowId: rwid, x: cx, y: cy, button: (req["button"] as? String) ?? "left", doubleClick: (req["doubleClick"] as? Bool) ?? false)
                return ["ok": ok, "backend": "cgevent_pid", "op": op, "pid": rpid, "windowId": rwid, "x": Int(round(cx)), "y": Int(round(cy)), "zeroFocus": true, "accessibilityGranted": trusted]
            }
            return ["ok": false, "backend": "ax", "accessibilityGranted": trusted, "error": "AXPress failed with AXError \(rc.rawValue)"]
        }
        if op == "set_value" || op == "type" {
            let text = (req["text"] as? String) ?? ""
            let rc = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, text as CFTypeRef)
            if rc == .success {
                return ["ok": true, "backend": "ax", "op": op, "length": text.count, "accessibilityGranted": trusted, "zeroFocus": true]
            }
            if allowPost {
                let n = postPidText(pid: rpid, text: text)
                return ["ok": n > 0, "backend": "cgevent_pid", "op": op, "length": n, "zeroFocus": true]
            }
            return ["ok": false, "backend": "ax", "accessibilityGranted": trusted, "error": "AXValue set failed with AXError \(rc.rawValue)"]
        }
        if op == "select" {
            var rc = AXUIElementSetAttributeValue(el, kAXSelectedAttribute as CFString, kCFBooleanTrue)
            if rc != .success { rc = AXUIElementPerformAction(el, kAXPressAction as CFString) }
            if rc == .success { return ["ok": true, "backend": "ax", "op": op, "accessibilityGranted": trusted, "zeroFocus": true] }
            return ["ok": false, "backend": "ax", "accessibilityGranted": trusted, "error": "AX select failed with AXError \(rc.rawValue)"]
        }
        if op == "expand" || op == "collapse" {
            let val: CFBoolean = (op == "expand") ? kCFBooleanTrue : kCFBooleanFalse
            let rc = AXUIElementSetAttributeValue(el, kAXDisclosingAttribute as CFString, val)
            if rc == .success { return ["ok": true, "backend": "ax", "op": op, "accessibilityGranted": trusted, "zeroFocus": true] }
            return ["ok": false, "backend": "ax", "accessibilityGranted": trusted, "error": "AXDisclosing failed with AXError \(rc.rawValue)"]
        }
        return ["ok": false, "backend": "ax", "error": "Unsupported macOS op: \(op)"]

    case "diff_grids":
        guard let aStr = req["beforeGrid"] as? String, let bStr = req["afterGrid"] as? String,
              let aData = Data(base64Encoded: aStr), let bData = Data(base64Encoded: bStr) else {
            return ["ok": false, "error": "Missing grid hashes"]
        }
        let pct = computeGridDiffPct([UInt8](aData), [UInt8](bData))
        return ["ok": true, "diffPct": pct, "visualChanged": pct >= 0.5]

    default:
        return ["ok": false, "error": "Unknown helper cmd: \(cmd)"]
    }
}

// Initialize non-activating NSApplication so borderless overlay windows work without Dock icon or focus steal
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)

// Handle stdin NDJSON loop on background queue while main thread drives AppKit RunLoop for overlays
DispatchQueue.global(qos: .userInitiated).async {
    if let readyData = try? JSONSerialization.data(withJSONObject: ["ready": true, "helper": "mac_swift", "pid": Int(ProcessInfo.processInfo.processIdentifier)]),
       let readyStr = String(data: readyData, encoding: .utf8) {
        fputs(readyStr + "\n", stdout)
        fflush(stdout)
    }
    while let line = readLine(strippingNewline: true) {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        var id: Any = 0
        var response: [String: Any]
        if let data = trimmed.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            id = obj["id"] ?? 0
            if (obj["cmd"] as? String) == "quit" {
                overlay.hide()
                exit(0)
            }
            response = handleCommand(obj)
        } else {
            response = ["ok": false, "error": "Invalid JSON request"]
        }
        response["id"] = id
        if let outData = try? JSONSerialization.data(withJSONObject: response),
           let outStr = String(data: outData, encoding: .utf8) {
            fputs(outStr + "\n", stdout)
            fflush(stdout)
        }
    }
    overlay.hide()
    exit(0)
}

app.run()
`;

export const WIN_PERSISTENT_DESKTOP_HELPER_PS1 = String.raw`$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes,WindowsBase

$cs = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Forms;

namespace Win {
  public class YulorOverlayForm : Form {
    private const int WS_EX_LAYERED = 0x80000;
    private const int WS_EX_TRANSPARENT = 0x20;
    private const int WS_EX_TOOLWINDOW = 0x80;
    private const int WS_EX_NOACTIVATE = 0x08000000;
    private const int WS_EX_TOPMOST = 0x8;
    [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);

    private string _label = "Yulor 后台操作中";

    public YulorOverlayForm() {
      this.FormBorderStyle = FormBorderStyle.None;
      this.ShowInTaskbar = false;
      this.TopMost = true;
      this.StartPosition = FormStartPosition.Manual;
      this.BackColor = Color.Magenta;
      this.TransparencyKey = Color.Magenta;
      this.DoubleBuffered = true;
    }

    protected override void OnHandleCreated(EventArgs e) {
      base.OnHandleCreated(e);
      try { SetWindowDisplayAffinity(this.Handle, 0x00000011u); } catch {}
    }

    protected override bool ShowWithoutActivation { get { return true; } }

    protected override CreateParams CreateParams {
      get {
        CreateParams cp = base.CreateParams;
        cp.ExStyle |= WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST;
        return cp;
      }
    }

    public void SetLabel(string label) {
      _label = string.IsNullOrEmpty(label) ? "Yulor 后台操作中" : label;
      this.Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e) {
      base.OnPaint(e);
      Graphics g = e.Graphics;
      g.SmoothingMode = SmoothingMode.AntiAlias;
      using (var pen = new Pen(Color.FromArgb(240, 31, 143, 255), 3f)) {
        g.DrawRectangle(pen, 2, 2, Math.Max(4, this.Width - 5), Math.Max(4, this.Height - 5));
      }
      if (!string.IsNullOrEmpty(_label)) {
        using (var font = new Font("Segoe UI", 9f, System.Drawing.FontStyle.Bold))
        using (var bg = new SolidBrush(Color.FromArgb(240, 20, 115, 235)))
        using (var fg = new SolidBrush(Color.White)) {
          SizeF sz = g.MeasureString(_label, font);
          float pw = Math.Min(this.Width - 12, sz.Width + 10);
          float ph = sz.Height + 4;
          g.FillRectangle(bg, 6, 6, Math.Max(40, pw), ph);
          g.DrawString(_label, font, fg, 11, 8);
        }
      }
    }
  }

  public class YulorPersistentHelper {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
    [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }

    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr val);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr h);
    [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
    [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO plii);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr hWnd);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT lpRect);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hWnd, IntPtr hdcBlt, uint nFlags);
    [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr hWnd, ref POINT lpPoint);
    [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    private static Thread _overlayThread = null;
    private static YulorOverlayForm _overlayForm = null;
    private static System.Windows.Forms.Timer _overlayTimer = null;
    private static readonly ManualResetEventSlim _overlayReady = new ManualResetEventSlim(false);

    public static void InitDpi() {
      try { if (!SetProcessDpiAwarenessContext((IntPtr)(-4))) SetProcessDPIAware(); }
      catch { try { SetProcessDPIAware(); } catch {} }
    }

    private static void EnsureOverlay() {
      if (_overlayThread != null && _overlayThread.IsAlive && _overlayForm != null) return;
      _overlayReady.Reset();
      _overlayThread = new Thread(() => {
        Application.EnableVisualStyles();
        _overlayForm = new YulorOverlayForm();
        _overlayTimer = new System.Windows.Forms.Timer();
        _overlayTimer.Tick += (s, e) => { _overlayTimer.Stop(); try { _overlayForm.Hide(); } catch {} };
        IntPtr _handle = _overlayForm.Handle;
        _overlayReady.Set();
        Application.Run();
      });
      _overlayThread.SetApartmentState(ApartmentState.STA);
      _overlayThread.IsBackground = true;
      _overlayThread.Start();
      _overlayReady.Wait(3000);
    }

    public static void ShowOverlay(int x, int y, int w, int h, string label, int durationMs) {
      try {
        EnsureOverlay();
        if (_overlayForm == null) return;
        int dur = Math.Max(300, Math.Min(10000, durationMs));
        _overlayForm.BeginInvoke((Action)(() => {
          _overlayTimer.Stop();
          _overlayForm.Bounds = new Rectangle(x - 4, y - 4, Math.Max(32, w + 8), Math.Max(32, h + 8));
          _overlayForm.SetLabel(label);
          ShowWindow(_overlayForm.Handle, 4); // SW_SHOWNOACTIVATE
          _overlayTimer.Interval = dur;
          _overlayTimer.Start();
        }));
      } catch {}
    }

    public static void HideOverlay() {
      try {
        if (_overlayForm != null && !_overlayForm.IsDisposed) {
          _overlayForm.BeginInvoke((Action)(() => { _overlayTimer.Stop(); _overlayForm.Hide(); }));
        }
      } catch {}
    }

    public static List<Dictionary<string, object>> ListDisplays() {
      var outList = new List<Dictionary<string, object>>();
      var screens = Screen.AllScreens;
      for (int i = 0; i < screens.Length; i++) {
        var s = screens[i];
        outList.Add(new Dictionary<string, object> {
          {"index", i}, {"name", s.DeviceName}, {"primary", s.Primary},
          {"bounds", new Dictionary<string, object> { {"x", s.Bounds.X}, {"y", s.Bounds.Y}, {"width", s.Bounds.Width}, {"height", s.Bounds.Height} }}
        });
      }
      return outList;
    }

    public static Dictionary<string, object> GetUserInputState() {
      var lii = new LASTINPUTINFO { cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO)) };
      long idleMs = 999999;
      if (GetLastInputInfo(ref lii)) {
        long diff = unchecked((uint)Environment.TickCount - lii.dwTime);
        idleMs = Math.Max(0, diff);
      }
      POINT pt; GetCursorPos(out pt);
      return new Dictionary<string, object> {
        {"ok", true}, {"idleMs", idleMs}, {"cursor", new Dictionary<string, object> { {"x", pt.X}, {"y", pt.Y} }}
      };
    }

    public static List<Dictionary<string, object>> ListWindows() {
      IntPtr fg = GetForegroundWindow();
      var res = new List<Dictionary<string, object>>();
      EnumWindows((h, l) => {
        if (!IsWindowVisible(h)) return true;
        int len = GetWindowTextLength(h);
        if (len <= 0) return true;
        var sb = new StringBuilder(len + 1);
        GetWindowText(h, sb, sb.Capacity);
        string title = sb.ToString().Trim();
        if (string.IsNullOrEmpty(title)) return true;
        uint pid = 0; GetWindowThreadProcessId(h, out pid);
        string app = "";
        try { app = Process.GetProcessById((int)pid).ProcessName; } catch {}
        RECT r; GetWindowRect(h, out r);
        res.Add(new Dictionary<string, object> {
          {"hwnd", h.ToInt64()}, {"pid", (int)pid}, {"app", app}, {"title", title},
          {"bounds", new Dictionary<string, object> { {"x", r.Left}, {"y", r.Top}, {"width", Math.Max(0, r.Right - r.Left)}, {"height", Math.Max(0, r.Bottom - r.Top)} }},
          {"minimized", IsIconic(h)}, {"maximized", IsZoomed(h)}, {"focused", h == fg}
        });
        return true;
      }, IntPtr.Zero);
      return res;
    }

    public static IntPtr FindWindow(long hwnd, int pid, string app, string title) {
      if (hwnd != 0) return new IntPtr(hwnd);
      IntPtr found = IntPtr.Zero;
      string appNorm = string.IsNullOrEmpty(app) ? "" : app.ToLowerInvariant().Replace(".exe", "");
      EnumWindows((h, l) => {
        if (!IsWindowVisible(h)) return true;
        uint wpid = 0; GetWindowThreadProcessId(h, out wpid);
        if (pid > 0 && (int)wpid != pid) return true;
        int len = GetWindowTextLength(h);
        var sb = new StringBuilder(Math.Max(1, len + 1));
        if (len > 0) GetWindowText(h, sb, sb.Capacity);
        string wtitle = sb.ToString();
        if (!string.IsNullOrEmpty(title) && wtitle.IndexOf(title, StringComparison.OrdinalIgnoreCase) < 0) return true;
        if (!string.IsNullOrEmpty(appNorm)) {
          string pname = "";
          try { pname = Process.GetProcessById((int)wpid).ProcessName.ToLowerInvariant(); } catch {}
          if (pname != appNorm && pname.IndexOf(appNorm, StringComparison.OrdinalIgnoreCase) < 0) return true;
        }
        if (len == 0 && pid == 0 && string.IsNullOrEmpty(appNorm)) return true;
        found = h; return false;
      }, IntPtr.Zero);
      return found;
    }

    private static bool IsBlankBitmap(Bitmap bmp) {
      int cols = Math.Min(7, bmp.Width), rows = Math.Min(7, bmp.Height);
      for (int r = 0; r < rows; r++) {
        int y = Math.Min(bmp.Height - 1, (int)((r + 0.5) * bmp.Height / rows));
        for (int c = 0; c < cols; c++) {
          int x = Math.Min(bmp.Width - 1, (int)((c + 0.5) * bmp.Width / cols));
          Color px = bmp.GetPixel(x, y);
          if (px.A > 0 && (px.R > 0 || px.G > 0 || px.B > 0)) return false;
        }
      }
      return true;
    }

    private static byte[] SampleGrid(Bitmap bmp) {
      int gw = 24, gh = 24;
      var buf = new byte[gw * gh * 3];
      using (var small = new Bitmap(gw, gh)) {
        using (var g = Graphics.FromImage(small)) {
          g.InterpolationMode = InterpolationMode.Low;
          g.DrawImage(bmp, 0, 0, gw, gh);
        }
        int idx = 0;
        for (int y = 0; y < gh; y++) {
          for (int x = 0; x < gw; x++) {
            Color c = small.GetPixel(x, y);
            buf[idx++] = c.R; buf[idx++] = c.G; buf[idx++] = c.B;
          }
        }
      }
      return buf;
    }

    public static double DiffGrids(string aB64, string bB64) {
      byte[] a = Convert.FromBase64String(aB64);
      byte[] b = Convert.FromBase64String(bB64);
      if (a.Length != b.Length || a.Length == 0) return 0;
      int n = a.Length / 3, changed = 0;
      for (int i = 0; i < n; i++) {
        int k = i * 3;
        if (Math.Abs(a[k] - b[k]) + Math.Abs(a[k+1] - b[k+1]) + Math.Abs(a[k+2] - b[k+2]) > 24) changed++;
      }
      return Math.Round((changed * 100.0) / n, 2);
    }

    public struct QItem { public AutomationElement El; public int Depth; public int[] Path; }

    public static Dictionary<string, object> InspectUia(long hwnd, int pid, string app, string title, int maxDepth, int maxNodes, string query) {
      IntPtr target = (hwnd != 0 || pid > 0 || !string.IsNullOrEmpty(app) || !string.IsNullOrEmpty(title))
        ? FindWindow(hwnd, pid, app, title) : GetForegroundWindow();
      if (target == IntPtr.Zero) return new Dictionary<string, object> { {"ok", false}, {"error", "Target window not found"} };
      AutomationElement root = null;
      try { root = AutomationElement.FromHandle(target); } catch (Exception ex) { return new Dictionary<string, object> { {"ok", false}, {"error", "UIAutomation FromHandle failed: " + ex.Message} }; }
      if (root == null) return new Dictionary<string, object> { {"ok", false}, {"error", "UIAutomation root unavailable"} };
      uint wpid = 0; GetWindowThreadProcessId(target, out wpid);
      int tlen = GetWindowTextLength(target); var tsb = new StringBuilder(Math.Max(1, tlen + 1)); if (tlen > 0) GetWindowText(target, tsb, tsb.Capacity);
      RECT wr; GetWindowRect(target, out wr);
      var winInfo = new Dictionary<string, object> { {"hwnd", target.ToInt64()}, {"pid", (int)wpid}, {"title", tsb.ToString()}, {"bounds", new Dictionary<string, object> { {"x", wr.Left}, {"y", wr.Top}, {"width", Math.Max(0, wr.Right - wr.Left)}, {"height", Math.Max(0, wr.Bottom - wr.Top)} }} };
      var nodes = new List<Dictionary<string, object>>();
      var q = new Queue<QItem>(); q.Enqueue(new QItem { El = root, Depth = 0, Path = new int[0] });
      var walker = TreeWalker.ControlViewWalker;
      string qL = (query ?? "").ToLowerInvariant();
      int scanned = 0, maxScan = Math.Max(maxNodes * 5, 600); bool truncated = false;
      while (q.Count > 0) {
        if (nodes.Count >= maxNodes || scanned >= maxScan) { truncated = true; break; }
        var cur = q.Dequeue(); scanned++;
        string name = "", ctype = "", aid = "", cls = "", val = null;
        bool enabled = true, offscreen = false, focused = false, isPwd = false;
        Dictionary<string, object> bounds = null;
        var pats = new List<string>();
        try {
          var c = cur.El.Current;
          name = (c.Name ?? "").Trim(); if (name.Length > 160) name = name.Substring(0, 160);
          ctype = c.ControlType != null ? c.ControlType.ProgrammaticName.Replace("ControlType.", "") : "";
          aid = (c.AutomationId ?? "").Trim(); cls = (c.ClassName ?? "").Trim();
          enabled = c.IsEnabled; offscreen = c.IsOffscreen; focused = c.HasKeyboardFocus; isPwd = c.IsPassword;
          Rect br = c.BoundingRectangle;
          if (!br.IsEmpty && !double.IsInfinity(br.Width) && !double.IsInfinity(br.Height) && br.Width > 0 && br.Height > 0) {
            bounds = new Dictionary<string, object> { {"x", (int)Math.Round(br.X)}, {"y", (int)Math.Round(br.Y)}, {"width", (int)Math.Round(br.Width)}, {"height", (int)Math.Round(br.Height)} };
          }
          foreach (var p in cur.El.GetSupportedPatterns()) {
            if (p == InvokePattern.Pattern) pats.Add("Invoke");
            else if (p == ValuePattern.Pattern) {
              pats.Add("Value");
              if (!isPwd) { try { object po; if (cur.El.TryGetCurrentPattern(ValuePattern.Pattern, out po)) { string v = ((ValuePattern)po).Current.Value; if (v != null) val = v.Length > 160 ? v.Substring(0, 160) : v; } } catch {} }
            }
            else if (p == TogglePattern.Pattern) pats.Add("Toggle");
            else if (p == SelectionItemPattern.Pattern) pats.Add("SelectionItem");
            else if (p == ExpandCollapsePattern.Pattern) pats.Add("ExpandCollapse");
            else if (p == ScrollPattern.Pattern) pats.Add("Scroll");
          }
        } catch { continue; }
        bool matches = string.IsNullOrEmpty(qL) || name.ToLowerInvariant().Contains(qL) || aid.ToLowerInvariant().Contains(qL) || ctype.ToLowerInvariant().Contains(qL) || cls.ToLowerInvariant().Contains(qL);
        if (matches && (cur.Depth == 0 || !string.IsNullOrEmpty(name) || !string.IsNullOrEmpty(aid) || pats.Count > 0)) {
          var item = new Dictionary<string, object> { {"index", nodes.Count}, {"depth", cur.Depth}, {"path", cur.Path}, {"controlType", ctype}, {"name", name}, {"automationId", aid}, {"enabled", enabled}, {"offscreen", offscreen}, {"focused", focused}, {"patterns", pats} };
          if (!string.IsNullOrEmpty(cls)) item["className"] = cls;
          if (bounds != null) item["bounds"] = bounds;
          if (val != null) item["value"] = val;
          if (isPwd) item["isPassword"] = true;
          nodes.Add(item);
        }
        if (cur.Depth < maxDepth) {
          try {
            var ch = walker.GetFirstChild(cur.El); int ci = 0;
            while (ch != null && ci < 80) {
              var cp = new int[cur.Path.Length + 1]; Array.Copy(cur.Path, cp, cur.Path.Length); cp[cur.Path.Length] = ci;
              q.Enqueue(new QItem { El = ch, Depth = cur.Depth + 1, Path = cp });
              ch = walker.GetNextSibling(ch); ci++;
            }
          } catch {}
        }
      }
      return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"window", winInfo}, {"count", nodes.Count}, {"truncated", truncated}, {"nodes", nodes} };
    }

    public static Dictionary<string, object> CaptureScreenshot(
      string format, int quality, int maxWidth, bool background, bool annotate,
      long hwnd, int pid, string app, string title, int? rx, int? ry, int? rw, int? rh
    ) {
      IntPtr hDesk = OpenInputDesktop(0, false, 0x0100);
      if (hDesk == IntPtr.Zero) return new Dictionary<string, object> { {"ok", false}, {"desktopLocked", true}, {"error", "Client desktop is locked or showing UAC secure desktop."} };
      CloseDesktop(hDesk);

      Rectangle vb = SystemInformation.VirtualScreen;
      if (vb.Width <= 0 || vb.Height <= 0) return new Dictionary<string, object> { {"ok", false}, {"desktopLocked", true}, {"error", "Desktop virtual screen unavailable."} };
      int capX = vb.Left, capY = vb.Top, capW = vb.Width, capH = vb.Height;
      IntPtr targetH = IntPtr.Zero;
      string captureMode = "screen"; bool bgFallback = false;

      if (rx.HasValue && ry.HasValue && rw.HasValue && rh.HasValue && rw.Value >= 16 && rh.Value >= 16) {
        capX = rx.Value; capY = ry.Value; capW = rw.Value; capH = rh.Value;
      } else if (hwnd != 0 || pid > 0 || !string.IsNullOrEmpty(title) || !string.IsNullOrEmpty(app)) {
        targetH = FindWindow(hwnd, pid, app, title);
        if (targetH != IntPtr.Zero) {
          RECT wr;
          if (GetWindowRect(targetH, out wr) && (wr.Right - wr.Left) >= 16 && (wr.Bottom - wr.Top) >= 16) {
            capX = wr.Left; capY = wr.Top; capW = wr.Right - wr.Left; capH = wr.Bottom - wr.Top;
          }
        }
      }

      var raw = new Bitmap(capW, capH);
      bool usedBg = false;
      if (background && !rx.HasValue && targetH != IntPtr.Zero && !IsIconic(targetH)) {
        using (var g = Graphics.FromImage(raw)) {
          IntPtr hdc = g.GetHdc();
          try {
            usedBg = PrintWindow(targetH, hdc, 2u);
            if (!usedBg) usedBg = PrintWindow(targetH, hdc, 0u);
          } finally { g.ReleaseHdc(hdc); }
        }
        if (usedBg && IsBlankBitmap(raw)) usedBg = false;
        if (usedBg) captureMode = "print_window"; else bgFallback = true;
      }
      if (!usedBg) {
        using (var g = Graphics.FromImage(raw)) { g.CopyFromScreen(capX, capY, 0, 0, raw.Size); }
      }

      byte[] grid = SampleGrid(raw);
      var marks = new List<Dictionary<string, object>>();
      if (annotate) {
        var uia = InspectUia(targetH != IntPtr.Zero ? targetH.ToInt64() : hwnd, pid, app, title, 6, 80, "");
        var uNodes = uia.ContainsKey("nodes") ? (uia["nodes"] as List<Dictionary<string, object>>) : null;
        if (uNodes != null) {
          foreach (var n in uNodes) {
            var b = n.ContainsKey("bounds") ? (n["bounds"] as Dictionary<string, object>) : null;
            if (b == null) continue;
            int bw = Convert.ToInt32(b["width"]), bh = Convert.ToInt32(b["height"]);
            if (bw < 6 || bh < 6) continue;
            var pats = n.ContainsKey("patterns") ? (n["patterns"] as List<string>) : null;
            string nm = n.ContainsKey("name") ? Convert.ToString(n["name"]) : "";
            bool interactive = (pats != null && pats.Count > 0);
            if (!interactive && string.IsNullOrEmpty(nm)) continue;
            marks.Add(new Dictionary<string, object> {
              {"mark", marks.Count + 1}, {"source", "uia"}, {"name", nm},
              {"controlType", n.ContainsKey("controlType") ? n["controlType"] : ""},
              {"automationId", n.ContainsKey("automationId") ? n["automationId"] : ""},
              {"path", n.ContainsKey("path") ? n["path"] : new int[0]},
              {"patterns", pats ?? new List<string>()}, {"bounds", b}
            });
            if (marks.Count >= 60) break;
          }
        }
      }

      int tw = capW, th = capH;
      if (maxWidth > 0 && capW > maxWidth) {
        tw = maxWidth;
        th = Math.Max(1, (int)Math.Round(capH * ((double)maxWidth / capW)));
      }
      Bitmap outBmp = (tw != capW || th != capH || marks.Count > 0) ? new Bitmap(tw, th) : raw;
      if (outBmp != raw) {
        using (var g = Graphics.FromImage(outBmp)) {
          g.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g.SmoothingMode = SmoothingMode.AntiAlias;
          g.DrawImage(raw, 0, 0, tw, th);
          if (marks.Count > 0) {
            double sx = (double)tw / capW, sy = (double)th / capH;
            using (var pen = new Pen(Color.FromArgb(235, 31, 143, 255), 1.5f))
            using (var bgBrush = new SolidBrush(Color.FromArgb(235, 20, 115, 235)))
            using (var fgBrush = new SolidBrush(Color.White))
            using (var font = new Font("Segoe UI", 8.5f, System.Drawing.FontStyle.Bold)) {
              foreach (var m in marks) {
                var b = (Dictionary<string, object>)m["bounds"];
                float mx = (float)((Convert.ToInt32(b["x"]) - capX) * sx);
                float my = (float)((Convert.ToInt32(b["y"]) - capY) * sy);
                float mw = (float)(Convert.ToInt32(b["width"]) * sx);
                float mh = (float)(Convert.ToInt32(b["height"]) * sy);
                if (mx + mw < 0 || my + mh < 0 || mx > tw || my > th) continue;
                g.DrawRectangle(pen, mx, my, mw, mh);
                string tag = Convert.ToString(m["mark"]);
                SizeF tsz = g.MeasureString(tag, font);
                float bx = Math.Max(0, Math.Min(tw - tsz.Width - 4, mx));
                float by = Math.Max(0, Math.Min(th - tsz.Height, my));
                g.FillRectangle(bgBrush, bx, by, Math.Max(15, tsz.Width + 2), tsz.Height);
                g.DrawString(tag, font, fgBrush, bx + 1, by);
              }
            }
          }
        }
        raw.Dispose();
      }

      byte[] imgBytes;
      using (var ms = new MemoryStream()) {
        if (format == "png") {
          outBmp.Save(ms, ImageFormat.Png);
        } else {
          ImageCodecInfo jpgCodec = null;
          foreach (var c in ImageCodecInfo.GetImageEncoders()) { if (c.MimeType == "image/jpeg") { jpgCodec = c; break; } }
          if (jpgCodec != null) {
            using (var ep = new EncoderParameters(1)) {
              ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
              outBmp.Save(ms, jpgCodec, ep);
            }
          } else { outBmp.Save(ms, ImageFormat.Jpeg); }
        }
        imgBytes = ms.ToArray();
      }
      outBmp.Dispose();

      POINT cp; GetCursorPos(out cp);
      var res = new Dictionary<string, object> {
        {"ok", true}, {"helper", "win_csharp"}, {"format", format},
        {"mime", format == "png" ? "image/png" : "image/jpeg"},
        {"bytes", imgBytes.Length}, {"nativeWidth", capW}, {"nativeHeight", capH},
        {"virtualLeft", capX}, {"virtualTop", capY}, {"imageWidth", tw}, {"imageHeight", th},
        {"scaleX", Math.Round((double)capW / Math.Max(1, tw), 4)},
        {"scaleY", Math.Round((double)capH / Math.Max(1, th), 4)},
        {"captureMode", captureMode},
        {"cursor", new Dictionary<string, object> { {"x", cp.X}, {"y", cp.Y} }},
        {"base64", Convert.ToBase64String(imgBytes)},
        {"gridHash", Convert.ToBase64String(grid)},
      };
      if (targetH != IntPtr.Zero) res["hwnd"] = targetH.ToInt64();
      if (bgFallback) res["backgroundFallback"] = true;
      if (annotate) { res["marks"] = marks; res["markCount"] = marks.Count; }
      return res;
    }

    private static IntPtr MakeLParam(int lo, int hi) { return new IntPtr(((hi & 0xFFFF) << 16) | (lo & 0xFFFF)); }
    private static ushort KeyToVk(string k) {
      if (string.IsNullOrEmpty(k)) return 0;
      switch (k) {
        case "enter": return 0x0D; case "tab": return 0x09; case "escape": return 0x1B;
        case "space": return 0x20; case "backspace": return 0x08; case "delete": return 0x2E;
        case "up": return 0x26; case "down": return 0x28; case "left": return 0x25; case "right": return 0x27;
        case "home": return 0x24; case "end": return 0x23; case "pageup": return 0x21; case "pagedown": return 0x22;
      }
      if (k.Length == 1) { char c = char.ToUpperInvariant(k[0]); if ((c >= 65 && c <= 90) || (c >= 48 && c <= 57)) return (ushort)c; }
      if (k.StartsWith("f") && k.Length <= 3) { int n; if (int.TryParse(k.Substring(1), out n) && n >= 1 && n <= 24) return (ushort)(0x6F + n); }
      return 0;
    }

    public static void PostClick(IntPtr hWnd, int x, int y, bool clientCoords, string button, bool dbl) {
      POINT pt = new POINT { X = x, Y = y };
      if (!clientCoords) ScreenToClient(hWnd, ref pt);
      IntPtr lp = MakeLParam(pt.X, pt.Y);
      uint dn = button == "right" ? 0x0204u : 0x0201u;
      uint up = button == "right" ? 0x0205u : 0x0202u;
      IntPtr wp = new IntPtr(button == "right" ? 0x0002 : 0x0001);
      PostMessage(hWnd, dn, wp, lp); Thread.Sleep(18); PostMessage(hWnd, up, IntPtr.Zero, lp);
      if (dbl && button != "right") { Thread.Sleep(35); PostMessage(hWnd, 0x0203u, wp, lp); Thread.Sleep(18); PostMessage(hWnd, up, IntPtr.Zero, lp); }
    }

    public static void PostScroll(IntPtr hWnd, int x, int y, string dir, int amount) {
      int delta = amount * 120;
      bool horiz = (dir == "left" || dir == "right");
      if (dir == "down" || dir == "left") delta = -delta;
      PostMessage(hWnd, horiz ? 0x020Eu : 0x020Au, new IntPtr((delta & 0xFFFF) << 16), MakeLParam(x, y));
    }

    public static AutomationElement FindControl(AutomationElement root, int[] path, string aid, string name, string ctype, int targetIdx) {
      var walker = TreeWalker.ControlViewWalker;
      if (path != null) {
        AutomationElement cur = root;
        for (int i = 0; i < path.Length && cur != null; i++) {
          AutomationElement ch = walker.GetFirstChild(cur);
          for (int k = 0; k < path[i] && ch != null; k++) ch = walker.GetNextSibling(ch);
          cur = ch;
        }
        return cur;
      }
      var q = new Queue<AutomationElement>(); q.Enqueue(root);
      int matched = 0, scanned = 0;
      string aidL = (aid ?? "").ToLowerInvariant(), nameL = (name ?? "").ToLowerInvariant(), ctL = (ctype ?? "").ToLowerInvariant();
      while (q.Count > 0 && scanned < 1200) {
        var el = q.Dequeue(); scanned++;
        try {
          var c = el.Current;
          string eAid = (c.AutomationId ?? "").ToLowerInvariant();
          string eName = (c.Name ?? "").ToLowerInvariant();
          string eCt = (c.ControlType != null ? c.ControlType.ProgrammaticName.Replace("ControlType.", "") : "").ToLowerInvariant();
          bool ok = true;
          if (!string.IsNullOrEmpty(aidL) && eAid != aidL) ok = false;
          if (!string.IsNullOrEmpty(nameL) && !eName.Contains(nameL)) ok = false;
          if (!string.IsNullOrEmpty(ctL) && eCt != ctL) ok = false;
          if (ok && (!string.IsNullOrEmpty(aidL) || !string.IsNullOrEmpty(nameL) || !string.IsNullOrEmpty(ctL))) {
            if (matched == targetIdx) return el;
            matched++;
          }
          var ch = walker.GetFirstChild(el); int ci = 0;
          while (ch != null && ci < 80) { q.Enqueue(ch); ch = walker.GetNextSibling(ch); ci++; }
        } catch {}
      }
      return null;
    }

    public static Dictionary<string, object> UiAction(
      string op, long hwnd, int pid, string app, string title, int[] path, string aid, string name, string ctype,
      int idx, string text, string dir, int amount, int? x, int? y, bool clientCoords, string button, bool dbl, bool allowPost, string[] keys
    ) {
      IntPtr target = (hwnd != 0 || pid > 0 || !string.IsNullOrEmpty(app) || !string.IsNullOrEmpty(title))
        ? FindWindow(hwnd, pid, app, title) : GetForegroundWindow();
      if (target == IntPtr.Zero) return new Dictionary<string, object> { {"ok", false}, {"error", "Target window not found"} };
      if (op == "post_click") {
        if (!x.HasValue || !y.HasValue) return new Dictionary<string, object> { {"ok", false}, {"error", "post_click requires x and y"} };
        PostClick(target, x.Value, y.Value, clientCoords, button, dbl);
        return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"hwnd", target.ToInt64()}, {"zeroFocus", true} };
      }
      if (op == "post_scroll") {
        PostScroll(target, x ?? 0, y ?? 0, dir, amount);
        return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"hwnd", target.ToInt64()}, {"direction", dir}, {"amount", amount}, {"zeroFocus", true} };
      }
      if (op == "post_key") {
        if (keys == null || keys.Length == 0) return new Dictionary<string, object> { {"ok", false}, {"error", "post_key requires keys"} };
        int sent = 0;
        foreach (var k in keys) { ushort vk = KeyToVk(k); if (vk != 0) { PostMessage(target, 0x0100u, new IntPtr(vk), IntPtr.Zero); Thread.Sleep(15); PostMessage(target, 0x0101u, new IntPtr(vk), IntPtr.Zero); sent++; } }
        return new Dictionary<string, object> { {"ok", sent > 0}, {"backend", "post_message"}, {"op", op}, {"hwnd", target.ToInt64()}, {"sent", sent}, {"zeroFocus", true} };
      }
      if (op == "post_type") {
        int sent = 0;
        foreach (char ch in (text ?? "")) { PostMessage(target, 0x0102u, new IntPtr(ch), IntPtr.Zero); sent++; }
        return new Dictionary<string, object> { {"ok", sent > 0}, {"backend", "post_message"}, {"op", op}, {"hwnd", target.ToInt64()}, {"length", sent}, {"zeroFocus", true} };
      }
      AutomationElement root = null;
      try { root = AutomationElement.FromHandle(target); } catch (Exception ex) { return new Dictionary<string, object> { {"ok", false}, {"error", "UIAutomation FromHandle failed: " + ex.Message} }; }
      if (root == null) return new Dictionary<string, object> { {"ok", false}, {"error", "UIAutomation root unavailable"} };
      AutomationElement el = (path != null || !string.IsNullOrEmpty(aid) || !string.IsNullOrEmpty(name) || !string.IsNullOrEmpty(ctype)) ? FindControl(root, path, aid, name, ctype, idx) : root;
      if (el == null) return new Dictionary<string, object> { {"ok", false}, {"error", "Matching UI control not found"} };
      string elName = ""; try { elName = el.Current.Name ?? ""; } catch {}
      object patObj;
      if (op == "invoke" || op == "click") {
        if (el.TryGetCurrentPattern(InvokePattern.Pattern, out patObj)) { ((InvokePattern)patObj).Invoke(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Invoke"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }
        if (el.TryGetCurrentPattern(TogglePattern.Pattern, out patObj)) { ((TogglePattern)patObj).Toggle(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Toggle"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }
        if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patObj)) { ((SelectionItemPattern)patObj).Select(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "SelectionItem"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }
        if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patObj)) { var ec = (ExpandCollapsePattern)patObj; if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand(); else ec.Collapse(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "ExpandCollapse"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }
        if (allowPost) {
          Rect br = el.Current.BoundingRectangle;
          if (!br.IsEmpty && br.Width > 0 && br.Height > 0) {
            PostClick(target, (int)Math.Round(br.X + br.Width / 2.0), (int)Math.Round(br.Y + br.Height / 2.0), false, button, dbl);
            return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"name", elName}, {"zeroFocus", true} };
          }
        }
        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support Invoke/Toggle/SelectionItem UIA patterns."} };
      }
      if (op == "set_value" || op == "type") {
        if (el.TryGetCurrentPattern(ValuePattern.Pattern, out patObj)) { ((ValuePattern)patObj).SetValue(text ?? ""); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Value"}, {"op", op}, {"name", elName}, {"length", (text ?? "").Length}, {"zeroFocus", true} }; }
        if (allowPost) {
          int sent = 0; foreach (char ch in (text ?? "")) { PostMessage(target, 0x0102u, new IntPtr(ch), IntPtr.Zero); sent++; }
          return new Dictionary<string, object> { {"ok", sent > 0}, {"backend", "post_message"}, {"op", op}, {"name", elName}, {"length", sent}, {"zeroFocus", true} };
        }
        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support ValuePattern."} };
      }
      if (op == "toggle") {
        if (el.TryGetCurrentPattern(TogglePattern.Pattern, out patObj)) { var tp = (TogglePattern)patObj; tp.Toggle(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Toggle"}, {"op", op}, {"name", elName}, {"state", tp.Current.ToggleState.ToString()}, {"zeroFocus", true} }; }
        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support TogglePattern."} };
      }
      if (op == "select") {
        if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out patObj)) { ((SelectionItemPattern)patObj).Select(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "SelectionItem"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }
        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support SelectionItemPattern."} };
      }
      if (op == "expand" || op == "collapse") {
        if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out patObj)) { var ec = (ExpandCollapsePattern)patObj; if (op == "expand") ec.Expand(); else ec.Collapse(); return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "ExpandCollapse"}, {"op", op}, {"name", elName}, {"zeroFocus", true} }; }
        return new Dictionary<string, object> { {"ok", false}, {"error", "Control does not support ExpandCollapsePattern."} };
      }
      if (op == "scroll") {
        if (el.TryGetCurrentPattern(ScrollPattern.Pattern, out patObj)) {
          var sp = (ScrollPattern)patObj;
          var hAmt = dir == "left" ? ScrollAmount.SmallDecrement : (dir == "right" ? ScrollAmount.SmallIncrement : ScrollAmount.NoAmount);
          var vAmt = dir == "up" ? ScrollAmount.SmallDecrement : (dir == "down" ? ScrollAmount.SmallIncrement : ScrollAmount.NoAmount);
          for (int i = 0; i < Math.Min(amount, 20); i++) sp.Scroll(hAmt, vAmt);
          return new Dictionary<string, object> { {"ok", true}, {"backend", "uia"}, {"pattern", "Scroll"}, {"op", op}, {"direction", dir}, {"amount", amount}, {"zeroFocus", true} };
        }
        PostScroll(target, x ?? 0, y ?? 0, dir, amount);
        return new Dictionary<string, object> { {"ok", true}, {"backend", "post_message"}, {"op", op}, {"direction", dir}, {"amount", amount}, {"zeroFocus", true} };
      }
      return new Dictionary<string, object> { {"ok", false}, {"error", "Unsupported op: " + op} };
    }
  }
}
'@

Add-Type -TypeDefinition $cs -ReferencedAssemblies System.Windows.Forms,System.Drawing,UIAutomationClient,UIAutomationTypes,WindowsBase
[Win.YulorPersistentHelper]::InitDpi()

function Invoke-WinOcrFromBase64([string]$b64, [int]$originX, [int]$originY, [string]$query) {
  try {
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
    $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType = WindowsRuntime]
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1') })[0]
    function AwaitWinRt($op, $resultType) {
      $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
      if (-not $task.Wait(8000)) { throw 'WinRT OCR operation timed out' }
      return $task.Result
    }
    $bytes = [Convert]::FromBase64String($b64)
    $ms = New-Object System.IO.MemoryStream(, $bytes)
    $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($ms)
    $decoder = AwaitWinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $sbmp = AwaitWinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -eq $engine) { return @{ ok = $false; backend = 'winrt_ocr'; error = 'Windows OCR language pack unavailable' } }
    $ocrRes = AwaitWinRt ($engine.RecognizeAsync($sbmp)) ([Windows.Media.Ocr.OcrResult])
    $qL = if ($query) { $query.ToLowerInvariant() } else { '' }
    $blocks = New-Object System.Collections.ArrayList
    foreach ($line in $ocrRes.Lines) {
      $txt = ([string]$line.Text).Trim()
      if (-not $txt) { continue }
      if ($qL -and -not $txt.ToLowerInvariant().Contains($qL)) { continue }
      $minX = 1e9; $minY = 1e9; $maxX = -1e9; $maxY = -1e9
      foreach ($w in $line.Words) {
        $r = $w.BoundingRect
        if ($r.X -lt $minX) { $minX = $r.X }
        if ($r.Y -lt $minY) { $minY = $r.Y }
        if (($r.X + $r.Width) -gt $maxX) { $maxX = $r.X + $r.Width }
        if (($r.Y + $r.Height) -gt $maxY) { $maxY = $r.Y + $r.Height }
      }
      if ($maxX -gt $minX -and $maxY -gt $minY) {
        [void]$blocks.Add(@{
          text = if ($txt.Length -gt 160) { $txt.Substring(0, 160) } else { $txt }
          bounds = @{
            x = [int][Math]::Round($originX + $minX)
            y = [int][Math]::Round($originY + $minY)
            width = [int][Math]::Round($maxX - $minX)
            height = [int][Math]::Round($maxY - $minY)
          }
        })
      }
      if ($blocks.Count -ge 120) { break }
    }
    $ms.Dispose()
    return @{ ok = $true; backend = 'winrt_ocr'; zeroFocus = $true; count = $blocks.Count; blocks = $blocks }
  } catch {
    return @{ ok = $false; backend = 'winrt_ocr'; error = ('WinRT OCR failed: ' + $_.Exception.Message) }
  }
}

[Console]::Out.WriteLine((ConvertTo-Json -InputObject @{ ready = $true; helper = 'win_csharp'; pid = $PID } -Compress))
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if (-not $trimmed) { continue }
  $id = 0
  $out = $null
  try {
    $req = ConvertFrom-Json -InputObject $trimmed
    $id = $req.id
    $cmd = [string]$req.cmd
    if ($cmd -eq 'quit') { [Win.YulorPersistentHelper]::HideOverlay(); break }
    elseif ($cmd -eq 'ping') {
      $out = @{ ok = $true; helper = 'win_csharp'; pid = $PID }
    }
    elseif ($cmd -eq 'displays') {
      $d = [Win.YulorPersistentHelper]::ListDisplays()
      $out = @{ ok = $true; count = $d.Count; displays = $d }
    }
    elseif ($cmd -eq 'windows') {
      $w = [Win.YulorPersistentHelper]::ListWindows()
      $out = @{ ok = $true; count = $w.Count; windows = $w }
    }
    elseif ($cmd -eq 'user_input_state') {
      $out = [Win.YulorPersistentHelper]::GetUserInputState()
    }
    elseif ($cmd -eq 'overlay_show') {
      [Win.YulorPersistentHelper]::ShowOverlay([int]$req.x, [int]$req.y, [int]$req.width, [int]$req.height, [string]$req.label, [int]($(if ($req.durationMs) { $req.durationMs } else { 1800 })))
      $out = @{ ok = $true }
    }
    elseif ($cmd -eq 'overlay_hide') {
      [Win.YulorPersistentHelper]::HideOverlay()
      $out = @{ ok = $true }
    }
    elseif ($cmd -eq 'screenshot') {
      $fmt = if ($req.format -eq 'png') { 'png' } else { 'jpeg' }
      $qual = if ($req.quality) { [int]$req.quality } else { 85 }
      $maxW = if ($req.fullResolution -eq $true) { 0 } elseif ($req.maxWidth) { [int]$req.maxWidth } else { 1600 }
      $bg = ($req.background -ne $false)
      $ann = ($req.annotate -eq $true)
      $rx = if ($null -ne $req.region) { [int]$req.region.x } else { $null }
      $ry = if ($null -ne $req.region) { [int]$req.region.y } else { $null }
      $rw = if ($null -ne $req.region) { [int]$req.region.width } else { $null }
      $rh = if ($null -ne $req.region) { [int]$req.region.height } else { $null }
      $out = [Win.YulorPersistentHelper]::CaptureScreenshot($fmt, $qual, $maxW, $bg, $ann, [long]($(if ($req.hwnd) { $req.hwnd } else { 0 })), [int]($(if ($req.pid) { $req.pid } else { 0 })), [string]$req.app, [string]$req.windowTitle, $rx, $ry, $rw, $rh)
      if ($req.includeOcr -eq $true -and $out.ok -eq $true) {
        $ocrCap = [Win.YulorPersistentHelper]::CaptureScreenshot('png', 90, 0, $bg, $false, [long]($(if ($req.hwnd) { $req.hwnd } else { 0 })), [int]($(if ($req.pid) { $req.pid } else { 0 })), [string]$req.app, [string]$req.windowTitle, $rx, $ry, $rw, $rh)
        if ($ocrCap.ok -eq $true) {
          $ocrRes = Invoke-WinOcrFromBase64 ([string]$ocrCap.base64) ([int]$ocrCap.virtualLeft) ([int]$ocrCap.virtualTop) ''
          if ($ocrRes.ok -eq $true) { $out['ocr'] = $ocrRes.blocks; $out['ocrCount'] = $ocrRes.count }
        }
      }
    }
    elseif ($cmd -eq 'ocr') {
      $bg = ($req.background -ne $false)
      $rx = if ($null -ne $req.region) { [int]$req.region.x } else { $null }
      $ry = if ($null -ne $req.region) { [int]$req.region.y } else { $null }
      $rw = if ($null -ne $req.region) { [int]$req.region.width } else { $null }
      $rh = if ($null -ne $req.region) { [int]$req.region.height } else { $null }
      $cap = [Win.YulorPersistentHelper]::CaptureScreenshot('png', 90, 0, $bg, $false, [long]($(if ($req.hwnd) { $req.hwnd } else { 0 })), [int]($(if ($req.pid) { $req.pid } else { 0 })), [string]$req.app, [string]$req.windowTitle, $rx, $ry, $rw, $rh)
      if ($cap.ok -ne $true) { $out = $cap }
      else { $out = Invoke-WinOcrFromBase64 ([string]$cap.base64) ([int]$cap.virtualLeft) ([int]$cap.virtualTop) ([string]$req.query) }
    }
    elseif ($cmd -eq 'ui_inspect') {
      $out = [Win.YulorPersistentHelper]::InspectUia([long]($(if ($req.hwnd) { $req.hwnd } else { 0 })), [int]($(if ($req.pid) { $req.pid } else { 0 })), [string]$req.app, [string]$req.windowTitle, [int]($(if ($req.maxDepth) { $req.maxDepth } else { 6 })), [int]($(if ($req.maxNodes) { $req.maxNodes } else { 120 })), [string]$req.query)
    }
    elseif ($cmd -eq 'ui_action') {
      $pArr = if ($null -ne $req.path) { [int[]]@($req.path) } else { $null }
      $kArr = if ($null -ne $req.keys) { [string[]]@($req.keys) } else { [string[]]@() }
      $nx = if ($null -ne $req.x) { [int]$req.x } else { $null }
      $ny = if ($null -ne $req.y) { [int]$req.y } else { $null }
      $out = [Win.YulorPersistentHelper]::UiAction([string]$req.op, [long]($(if ($req.hwnd) { $req.hwnd } else { 0 })), [int]($(if ($req.pid) { $req.pid } else { 0 })), [string]$req.app, [string]$req.windowTitle, $pArr, [string]$req.automationId, [string]$req.name, [string]$req.controlType, [int]($(if ($req.index) { $req.index } else { 0 })), [string]$req.text, [string]($(if ($req.direction) { $req.direction } else { 'down' })), [int]($(if ($req.amount) { $req.amount } else { 3 })), $nx, $ny, [bool]($req.clientCoords -eq $true), [string]($(if ($req.button) { $req.button } else { 'left' })), [bool]($req.doubleClick -eq $true), [bool]($req.allowPostMessage -eq $true), $kArr)
    }
    elseif ($cmd -eq 'diff_grids') {
      $pct = [Win.YulorPersistentHelper]::DiffGrids([string]$req.beforeGrid, [string]$req.afterGrid)
      $out = @{ ok = $true; diffPct = $pct; visualChanged = ($pct -ge 0.5) }
    }
    else {
      $out = @{ ok = $false; error = ('Unknown helper cmd: ' + $cmd) }
    }
  } catch {
    $out = @{ ok = $false; error = $_.Exception.Message }
  }
  $out['id'] = $id
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Depth 8 -Compress))
  [Console]::Out.Flush()
}
`;

/**
 * Generates the embedded JavaScript runtime snippet inside `yulor-companion.mjs`
 * that manages the persistent macOS Swift / Windows PowerShell-C# helper lifecycle,
 * per-member Set-of-Mark coordinate cache, visual feedback overlay, and clean shutdown.
 */
export function buildCompanionPersistentHelperRuntime(): string {
    return `
// ==================== PERSISTENT NATIVE DESKTOP HELPER & MARK CACHE (v1.8.0) ====================
const MAC_PERSISTENT_HELPER_SWIFT = ${JSON.stringify(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT)};
const WIN_PERSISTENT_HELPER_PS1 = ${JSON.stringify(WIN_PERSISTENT_DESKTOP_HELPER_PS1)};
const HELPERS_DIR = path.join(BASE_DIR, 'helpers');
const HELPER_IDLE_MS = 15 * 60 * 1000;
const MEMBER_MARK_TTL_MS = 10 * 60 * 1000;
const MEMBER_DESKTOP_MARKS = new Map();

function ensureSafeHelpersDir() {
  mkdirSync(BASE_DIR, { recursive: true, mode: 0o700 });
  if (existsSync(HELPERS_DIR)) {
    const lst = lstatSync(HELPERS_DIR);
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new Error('Refused: helpers directory is a symlink or non-directory');
    }
  } else {
    mkdirSync(HELPERS_DIR, { recursive: true, mode: 0o700 });
  }
  try { chmodSync(HELPERS_DIR, 0o700); } catch {}
  return realpathSync(HELPERS_DIR);
}

function writeHelperFileSafe(dir, filename, content, mode) {
  const target = path.join(dir, filename);
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) {
    throw new Error('Refused: helper target is a symlink: ' + filename);
  }
  const tmp = path.join(dir, '.' + filename + '.tmp-' + process.pid + '-' + Date.now());
  writeFileSync(tmp, content, { encoding: 'utf8', mode });
  try { chmodSync(tmp, mode); } catch {}
  renameSync(tmp, target);
  return target;
}

function pruneOldHelperFiles(dir, prefix, keepNames) {
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix) || keepNames.has(name)) continue;
      const full = path.join(dir, name);
      try {
        if (!lstatSync(full).isSymbolicLink()) unlinkSync(full);
      } catch {}
    }
  } catch {}
}

function findTrustedSwiftc() {
  // Never probe /usr/bin/swiftc directly: on a stock Mac without Command Line Tools
  // it is an xcrun stub that pops up an interactive "Install developer tools" dialog.
  const candidates = [];
  try {
    const devDirRes = spawnSync('/usr/bin/xcode-select', ['-p'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (devDirRes.status === 0) {
      const devDir = String(devDirRes.stdout || '').trim();
      if (devDir && path.isAbsolute(devDir)) {
        candidates.push(
          path.join(devDir, 'usr', 'bin', 'swiftc'),
          path.join(devDir, 'Toolchains', 'XcodeDefault.xctoolchain', 'usr', 'bin', 'swiftc'),
        );
      }
    }
  } catch {}
  candidates.push(
    '/Library/Developer/CommandLineTools/usr/bin/swiftc',
    '/Applications/Xcode.app/Contents/Developer/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc',
  );
  for (const p of candidates) {
    try {
      if (existsSync(p) && statSync(p).isFile()) return p;
    } catch {}
  }
  return null;
}

function findTrustedWinPowerShell() {
  const sysRoot = process.env.SystemRoot || 'C:\\\\Windows';
  const full = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    if (existsSync(full) && !lstatSync(full).isSymbolicLink() && statSync(full).isFile()) return full;
  } catch {}
  return null;
}

const PERSISTENT_HELPER = {
  proc: null,
  readyPromise: null,
  pending: new Map(),
  seq: 0,
  buf: '',
  lastUsedAt: 0,
  failedUntil: 0,
  backend: null,
};

function rejectAllHelperPending(reason) {
  for (const [, p] of PERSISTENT_HELPER.pending) {
    clearTimeout(p.timer);
    p.reject(new Error(reason));
  }
  PERSISTENT_HELPER.pending.clear();
}

function shutdownPersistentDesktopHelper() {
  const proc = PERSISTENT_HELPER.proc;
  PERSISTENT_HELPER.proc = null;
  PERSISTENT_HELPER.readyPromise = null;
  PERSISTENT_HELPER.buf = '';
  PERSISTENT_HELPER.backend = null;
  rejectAllHelperPending('Persistent desktop helper shut down');
  if (!proc) return;
  try {
    if (proc.stdin && !proc.stdin.destroyed) {
      proc.stdin.write(JSON.stringify({ id: 0, cmd: 'quit' }) + '\\n');
      proc.stdin.end();
    }
  } catch {}
  setTimeout(() => {
    try { if (!proc.killed) proc.kill(); } catch {}
  }, 300).unref();
}

setInterval(() => {
  if (PERSISTENT_HELPER.proc && PERSISTENT_HELPER.lastUsedAt > 0 && (Date.now() - PERSISTENT_HELPER.lastUsedAt) > HELPER_IDLE_MS) {
    shutdownPersistentDesktopHelper();
  }
  const now = Date.now();
  for (const [k, v] of MEMBER_DESKTOP_MARKS.entries()) {
    if (!v || (now - v.updatedAt) > MEMBER_MARK_TTL_MS) MEMBER_DESKTOP_MARKS.delete(k);
  }
}, 60_000).unref();

process.on('exit', () => {
  try {
    if (PERSISTENT_HELPER.proc && !PERSISTENT_HELPER.proc.killed) {
      PERSISTENT_HELPER.proc.kill();
    }
  } catch {}
});

async function ensurePersistentDesktopHelper() {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return null;
  if (process.env.YULOR_DISABLE_PERSISTENT_HELPER === '1') return null;
  if (PERSISTENT_HELPER.failedUntil > Date.now()) return null;
  if (PERSISTENT_HELPER.proc && !PERSISTENT_HELPER.proc.killed && PERSISTENT_HELPER.readyPromise) {
    return PERSISTENT_HELPER.readyPromise;
  }
  if (PERSISTENT_HELPER.readyPromise) return PERSISTENT_HELPER.readyPromise;

  const startPromise = (async () => {
    try {
      const dir = ensureSafeHelpersDir();
      let child = null;
      let readyTimeoutMs = 15_000;
      let backendName = null;

      if (process.platform === 'darwin') {
        const swiftc = findTrustedSwiftc();
        if (!swiftc) {
          PERSISTENT_HELPER.failedUntil = Date.now() + 30 * 60 * 1000;
          return null;
        }
        const hash = createHash('sha256').update(MAC_PERSISTENT_HELPER_SWIFT).digest('hex').slice(0, 12);
        const srcName = 'mac-helper-' + hash + '.swift';
        const binName = 'mac-helper-' + hash;
        const binPath = path.join(dir, binName);
        let needCompile = true;
        if (existsSync(binPath)) {
          const lst = lstatSync(binPath);
          if (lst.isSymbolicLink()) throw new Error('Refused: mac helper binary is a symlink');
          if (lst.isFile() && lst.size > 10_000) needCompile = false;
        }
        if (needCompile) {
          const srcPath = writeHelperFileSafe(dir, srcName, MAC_PERSISTENT_HELPER_SWIFT, 0o600);
          const tmpBin = path.join(dir, '.' + binName + '.tmp-' + process.pid + '-' + Date.now());
          try {
            await execFileAsync(swiftc, ['-O', '-o', tmpBin, srcPath], { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 });
            try { chmodSync(tmpBin, 0o700); } catch {}
            renameSync(tmpBin, binPath);
          } catch (compileErr) {
            try { if (existsSync(tmpBin)) unlinkSync(tmpBin); } catch {}
            throw compileErr;
          }
          pruneOldHelperFiles(dir, 'mac-helper-', new Set([srcName, binName]));
        }
        child = spawn(binPath, [], { stdio: ['pipe', 'pipe', 'pipe'] });
        readyTimeoutMs = 10_000;
        backendName = 'mac_swift';
      } else {
        const ps1Content = '\\uFEFF' + WIN_PERSISTENT_HELPER_PS1;
        const fullHash = createHash('sha256').update(ps1Content).digest('hex');
        const hash = fullHash.slice(0, 12);
        const ps1Name = 'win-helper-' + hash + '.ps1';
        const ps1Path = path.join(dir, ps1Name);
        let needWritePs1 = true;
        if (existsSync(ps1Path)) {
          const lst = lstatSync(ps1Path);
          if (lst.isSymbolicLink() || !lst.isFile()) {
            throw new Error('Refused: win helper script is a symlink or non-file');
          }
          const existingHash = createHash('sha256').update(readFileSync(ps1Path, 'utf8')).digest('hex');
          if (existingHash === fullHash) needWritePs1 = false;
        }
        if (needWritePs1) {
          writeHelperFileSafe(dir, ps1Name, ps1Content, 0o600);
        }
        pruneOldHelperFiles(dir, 'win-helper-', new Set([ps1Name]));
        const psBin = findTrustedWinPowerShell();
        if (!psBin) {
          PERSISTENT_HELPER.failedUntil = Date.now() + 30 * 60 * 1000;
          return null;
        }
        child = spawn(psBin, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ps1Path], {
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        readyTimeoutMs = 25_000;
        backendName = 'win_csharp';
      }

      PERSISTENT_HELPER.proc = child;
      PERSISTENT_HELPER.buf = '';
      PERSISTENT_HELPER.backend = backendName;

      const ready = await new Promise((resolveReady, rejectReady) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { child.kill(); } catch {}
          rejectReady(new Error('Persistent helper startup timed out'));
        }, readyTimeoutMs);

        const onData = (chunk) => {
          PERSISTENT_HELPER.buf += chunk.toString('utf8');
          let nl = PERSISTENT_HELPER.buf.indexOf('\\n');
          while (nl !== -1) {
            const line = PERSISTENT_HELPER.buf.slice(0, nl).trim();
            PERSISTENT_HELPER.buf = PERSISTENT_HELPER.buf.slice(nl + 1);
            nl = PERSISTENT_HELPER.buf.indexOf('\\n');
            if (!line) continue;
            let msg;
            try { msg = JSON.parse(line); } catch { continue; }
            if (msg && msg.ready === true && !settled) {
              settled = true;
              clearTimeout(timer);
              PERSISTENT_HELPER.lastUsedAt = Date.now();
              resolveReady(true);
              continue;
            }
            if (msg && msg.id !== undefined && PERSISTENT_HELPER.pending.has(msg.id)) {
              const entry = PERSISTENT_HELPER.pending.get(msg.id);
              PERSISTENT_HELPER.pending.delete(msg.id);
              clearTimeout(entry.timer);
              entry.resolve(msg);
            }
          }
        };

        child.stdout.on('data', onData);
        child.stderr.on('data', () => {});
        child.stdin.on('error', () => {});
        child.on('error', (err) => {
          if (!settled) { settled = true; clearTimeout(timer); rejectReady(err); }
          if (PERSISTENT_HELPER.proc === child) {
            PERSISTENT_HELPER.proc = null;
            PERSISTENT_HELPER.readyPromise = null;
            PERSISTENT_HELPER.backend = null;
            rejectAllHelperPending('Persistent helper error: ' + String(err.message || err));
          }
        });
        child.on('exit', (code) => {
          if (!settled) { settled = true; clearTimeout(timer); rejectReady(new Error('Persistent helper exited early with code ' + code)); }
          if (PERSISTENT_HELPER.proc === child) {
            PERSISTENT_HELPER.proc = null;
            PERSISTENT_HELPER.readyPromise = null;
            PERSISTENT_HELPER.backend = null;
            rejectAllHelperPending('Persistent helper exited with code ' + code);
          }
        });
      });

      return ready ? child : null;
    } catch {
      PERSISTENT_HELPER.proc = null;
      PERSISTENT_HELPER.backend = null;
      PERSISTENT_HELPER.failedUntil = Date.now() + 30 * 60 * 1000;
      return null;
    }
  })();

  PERSISTENT_HELPER.readyPromise = startPromise;
  startPromise.finally(() => {
    if (PERSISTENT_HELPER.readyPromise === startPromise && !PERSISTENT_HELPER.proc) {
      PERSISTENT_HELPER.readyPromise = null;
    }
  });
  return startPromise;
}

async function callPersistentDesktopHelper(cmd, payload = {}, timeoutMs = 15_000) {
  const proc = await ensurePersistentDesktopHelper();
  if (!proc || proc.killed || !proc.stdin || proc.stdin.destroyed) return null;
  PERSISTENT_HELPER.lastUsedAt = Date.now();
  const id = ++PERSISTENT_HELPER.seq;
  return new Promise((resolveCall, rejectCall) => {
    const timer = setTimeout(() => {
      PERSISTENT_HELPER.pending.delete(id);
      rejectCall(new Error('Persistent helper command timeout: ' + cmd));
    }, Math.max(1000, timeoutMs));
    PERSISTENT_HELPER.pending.set(id, { resolve: resolveCall, reject: rejectCall, timer });
    try {
      proc.stdin.write(JSON.stringify({ ...payload, id, cmd }) + '\\n');
    } catch (err) {
      PERSISTENT_HELPER.pending.delete(id);
      clearTimeout(timer);
      rejectCall(err);
    }
  });
}

function rememberDesktopMarks(memberId, meta, marks) {
  if (!Array.isArray(marks) || marks.length === 0) return;
  const key = String(memberId || '_default');
  const marksById = new Map();
  for (const m of marks) {
    const id = Number(m?.mark);
    if (Number.isInteger(id) && id > 0) marksById.set(id, m);
  }
  if (marksById.size === 0) return;
  MEMBER_DESKTOP_MARKS.set(key, {
    updatedAt: Date.now(),
    hwnd: meta?.hwnd || meta?.windowId || 0,
    windowId: meta?.windowId || meta?.hwnd || 0,
    pid: meta?.pid || 0,
    app: meta?.app || '',
    windowTitle: meta?.windowTitle || '',
    virtualLeft: meta?.virtualLeft || 0,
    virtualTop: meta?.virtualTop || 0,
    marksById,
  });
}

function resolveDesktopMark(memberId, rawMark) {
  const id = Number(rawMark);
  if (!Number.isInteger(id) || id <= 0) return null;
  const key = String(memberId || '_default');
  const entry = MEMBER_DESKTOP_MARKS.get(key);
  if (!entry || (Date.now() - entry.updatedAt) > MEMBER_MARK_TTL_MS) return null;
  const mark = entry.marksById.get(id);
  if (!mark) return null;
  return { mark, context: entry };
}

function maybeShowDesktopOverlay(policy, bounds, label, durationMs = 1800) {
  if (!policy || policy.showVisualOverlay === false) return;
  if (!bounds || typeof bounds !== 'object') return;
  const w = Math.round(Number(bounds.width) || 0);
  const h = Math.round(Number(bounds.height) || 0);
  if (w < 16 || h < 16) return;
  const x = Math.round(Number(bounds.x) || 0);
  const y = Math.round(Number(bounds.y) || 0);
  const safeLabel = String(label || 'Yulor 后台操作中').slice(0, 60);
  callPersistentDesktopHelper('overlay_show', { x, y, width: w, height: h, label: safeLabel, durationMs }, 2500).catch(() => {});
}
`;
}
