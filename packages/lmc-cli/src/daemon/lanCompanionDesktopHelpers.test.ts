import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
    buildCompanionPersistentHelperRuntime,
    MAC_PERSISTENT_DESKTOP_HELPER_SWIFT,
    WIN_PERSISTENT_DESKTOP_HELPER_PS1,
} from './lanCompanionDesktopHelpers';
import { buildYulorCompanionScript, YULOR_COMPANION_VERSION } from './lanCompanion';
import { LATEST_YULOR_COMPANION_VERSION } from './sharedUserEnv';

describe('Yulor Companion v1.8.0 persistent desktop helpers', () => {
    it('emits syntactically valid ESM for yulor-companion.mjs', () => {
        expect(YULOR_COMPANION_VERSION).toBe(LATEST_YULOR_COMPANION_VERSION);
        const script = buildYulorCompanionScript();
        const tmpDir = mkdtempSync(join(os.tmpdir(), 'yulor-comp-syntax-'));
        try {
            const file = join(tmpDir, 'yulor-companion.mjs');
            writeFileSync(file, script, 'utf8');
            execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
        } finally {
            rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('contains modern macOS Swift ScreenCaptureKit, Apple Vision OCR, CoreText Set-of-Mark, CGEventPostToPid, and non-activating overlay', () => {
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('import ScreenCaptureKit');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('import CoreText');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('VNRecognizeTextRequest');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('postToPid');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('CGEventField(rawValue: 91)');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('CTLineDraw');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('setActivationPolicy(.prohibited)');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('ignoresMouseEvents = true');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).toContain('sharingType = .none');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).not.toContain('CGWindowListCreateImage');
        expect(MAC_PERSISTENT_DESKTOP_HELPER_SWIFT).not.toContain('`');
    });

    it('contains Windows PowerShell 5.1 (C# 5) compatible persistent helper with WinRT OCR, UIA, PostMessage, and WS_EX_NOACTIVATE overlay', () => {
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).toContain('WS_EX_NOACTIVATE');
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).toContain('WS_EX_TRANSPARENT');
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).toContain('SetWindowDisplayAffinity');
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).toContain('Windows.Media.Ocr.OcrEngine');
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).toContain('PrintWindow');
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).toContain('PostMessage');
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).toContain('AutomationElement.FromHandle');
        // Ensure zero C# 7 pattern matching casts that break Windows PowerShell 5.1 Add-Type
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).not.toMatch(/\bis\s+List</);
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).not.toMatch(/\bis\s+Dictionary</);
        expect(WIN_PERSISTENT_DESKTOP_HELPER_PS1).not.toContain('`');
    });

    it('runtime snippet isolates helper files and per-member mark cache safely', () => {
        const runtime = buildCompanionPersistentHelperRuntime();
        expect(runtime).toContain('ensureSafeHelpersDir');
        expect(runtime).toContain('findTrustedSwiftc');
        expect(runtime).toContain('/usr/bin/xcode-select');
        expect(runtime).not.toContain("'/usr/bin/swiftc'");
        expect(runtime).toContain('findTrustedWinPowerShell');
        expect(runtime).not.toContain("return 'powershell.exe'");
        expect(runtime).toContain('MEMBER_DESKTOP_MARKS');
        expect(runtime).toContain('shutdownPersistentDesktopHelper');
        expect(runtime).toContain('maybeShowDesktopOverlay');
        expect(runtime).toContain('HELPER_IDLE_MS = 15 * 60 * 1000');
    });
});
