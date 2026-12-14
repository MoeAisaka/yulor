import { describe, expect, it, vi } from 'vitest';
import { NativeTerminalRelay, encodeNativeInput, nativeBlockingMenu, nativeBlockingMenuNotice, nativeComposerHasDraft, nativeComposerReady, nativeStaleResumeChoice, sanitizeNativeText, unwrapNativePaste } from './terminalRelay';
function setup() {
    let now = 100;
    const write = vi.fn();
    const relay = new NativeTerminalRelay({ write, now: () => now, screen: () => ({ lines: ['native consent'], cursor: { x: 0, y: 0 }, composer: false }) });
    relay.claim('client_001');
    const request = { clientId: 'client_001', epoch: relay.epoch, revision: 0, requestId: 'request_001', input: { type: 'choice' as const, choice: 2 } };
    return { relay, request, write, tick: () => { now += 16000; } };
}
const AUTOCOMPACT_MENU = ['Claude Code v2.1.337', 'Fable 5.1 with medium effort · Claude Ultra', '',
    'Permission Required: Autocompact now defaults to 400k tokens',
    'Auto will now compact near 400k tokens instead of 1M. Quality should stay the same for most tasks at',
    'lower usage and cost, especially on long sessions. You can change your model\'s compaction threshold',
    'at any time with /autocompact.', '1. Apply (all models)', '2. Apply (Fable 5.1 only)', '3. Keep 1M',
    'Select with numbers [1-3]. Then Enter to submit or Escape to cancel:', '', ''];
// Claude Code 2.1.337 opening a folder it has never been told to trust,
// captured from a 100-column terminal before any session exists.
const TRUST_MENU = ['', '─'.repeat(100), ' Accessing workspace:', '', ' /Users/someone/projects/new-worktree', '',
    ' Quick safety check: Is this a project you created or one you trust? (Like your own code, a',
    ' well-known open source project, or work from your team). If not, take a moment to review what\'s in',
    ' this folder first.', '', ' Claude Code\'ll be able to read, edit, and execute files here.', '', ' Security guide', '',
    ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel'];
describe('native blocking menus', () => {
    it('reports the one-time autocompact choice that held a handoff in the queue', () => {
        expect(nativeComposerReady(AUTOCOMPACT_MENU, { x: 69, y: 10 })).toBe(false);
        expect(nativeBlockingMenu(AUTOCOMPACT_MENU)).toEqual({
            title: AUTOCOMPACT_MENU.slice(3, 7),
            options: ['1. Apply (all models)', '2. Apply (Fable 5.1 only)', '3. Keep 1M'],
        });
    });
    it('reads an arrow-style menu and strips its pointer', () => {
        expect(nativeBlockingMenu(['Choose a theme', '❯ 1. Dark', '  2. Light', 'Enter to confirm · Esc to cancel'])?.options).toEqual(['1. Dark', '2. Light']);
    });
    it('ignores an answered menu left above a live composer, busy output and single lines', () => {
        expect(nativeBlockingMenu([...AUTOCOMPACT_MENU.slice(0, 11), 'Worked for 3s', '$'])).toBeNull();
        expect(nativeBlockingMenu(['Frolicking… · esc to interrupt', '$'])).toBeNull();
        expect(nativeBlockingMenu(['1. Only one', 'Select with numbers [1-1]. Then Enter to submit or Escape to cancel:'])).toBeNull();
        expect(nativeBlockingMenu([])).toBeNull();
    });
    it('reports the folder trust question, an arrow-key menu shown before a session starts', () => {
        expect(nativeComposerReady(TRUST_MENU, { x: 1, y: 14 })).toBe(false);
        const menu = nativeBlockingMenu(TRUST_MENU)!;
        expect(menu.options).toEqual(['No, exit', 'Yes, I trust this folder']);
        expect(menu.arrows).toBe(true);
        expect(menu.title[0]).toContain('Quick safety check');
        expect(menu.title.at(-1)).toBe('Security guide');
        expect(menu.title.join(' ')).not.toContain('Accessing workspace');
        const notice = nativeBlockingMenuNotice(menu, true);
        expect(notice).toContain('启动时');
        expect(notice).toContain('方向键');
        expect(notice).toContain('Yes, I trust this folder');
        // A numbered menu keeps its own wording.
        expect(nativeBlockingMenuNotice(nativeBlockingMenu(AUTOCOMPACT_MENU)!, false)).toContain('按对应数字后回车');
    });
    it('does not take ordinary output above a confirm hint for a menu', () => {
        expect(nativeBlockingMenu(['Wrote 3 files', 'Review the summary below', '', 'Enter to confirm · Esc to cancel'])).toBeNull();
        expect(nativeBlockingMenu(['❯ only one row', '', 'Enter to confirm · Esc to cancel'])).toBeNull();
        expect(nativeBlockingMenu(['❯ first', '❯ second', 'Enter to confirm · Esc to cancel'])).toBeNull();
    });
    it('bounds long menu lines', () => {
        const menu = nativeBlockingMenu(['x'.repeat(400), '1. a', '2. b', 'Enter to confirm · Esc to cancel'])!;
        expect(menu.title[0]).toHaveLength(160);
    });
    it('detects Claude 2.1.346 lowercase footer and y./n. folder trust menus', () => {
        const linesWithBoth = [
            '─'.repeat(80),
            'Accessing workspace:',
            '/Users/someone/worktrees/task-1',
            '',
            'Quick safety check: Is this a project you created or one you trust?',
            '',
            'y. Yes, I trust this folder and its repository',
            'n. No, exit',
            'Enter y/n:',
            'enter to confirm · esc to cancel',
        ];
        const menu = nativeBlockingMenu(linesWithBoth)!;
        expect(menu.yesNo).toBe(true);
        expect(menu.arrows).toBeUndefined();
        expect(menu.options).toEqual(['y. Yes, I trust this folder and its repository', 'n. No, exit']);
        expect(nativeBlockingMenuNotice(menu, true)).toContain('按 y 或 n 后回车');

        const linesDirectFooter = [
            'Quick safety check: Is this a project you trust?',
            'y. Yes, I trust this folder',
            'n. No, exit',
            'Enter y/n:',
        ];
        expect(nativeBlockingMenu(linesDirectFooter)?.yesNo).toBe(true);

        // Lowercase arrow footer also works.
        const lowerArrow = ['Choose one', '❯ First', '  Second', 'enter to confirm · esc to cancel'];
        expect(nativeBlockingMenu(lowerArrow)?.arrows).toBe(true);
    });
    it('detects Claude 2.1.346 stacked dual-footer stale-session resume dialog and extracts summary choice', () => {
        const staleResume = [
            'Crunched for 2m 12s · done 8:51 AM',
            'This session is 4h 49m old and 904.5k tokens.',
            'Resuming the full session uses a lot of your usage limits. Resuming from a summary uses less.',
            '1. Resume from summary (instant, recommended)',
            '2. Resume full session as-is',
            "3. Don't ask again",
            'Select with numbers [1-3]. Then Enter to submit:',
            'enter to confirm · esc to cancel',
        ];
        const menu = nativeBlockingMenu(staleResume);
        expect(menu).toEqual({
            title: [
                'Crunched for 2m 12s · done 8:51 AM',
                'This session is 4h 49m old and 904.5k tokens.',
                'Resuming the full session uses a lot of your usage limits. Resuming from a summary uses less.',
            ],
            options: [
                '1. Resume from summary (instant, recommended)',
                '2. Resume full session as-is',
                "3. Don't ask again",
            ],
        });
        expect(nativeStaleResumeChoice(staleResume)).toEqual({
            summaryChoice: 1,
            fullChoice: 2,
            menu,
        });
        // Unrelated numbered menus are never mistaken for a stale-resume dialog.
        expect(nativeStaleResumeChoice(AUTOCOMPACT_MENU)).toBeNull();
    });
});
describe('native terminal ownership and input', () => {
    it('does not mistake input revisions for an engine response', () => {
        const { relay, request } = setup();
        relay.input(request); relay.inputChanged();
        expect(relay.revision).toBe(2); expect(relay.outputRevision).toBe(0);
        relay.outputChanged(); expect(relay.outputRevision).toBe(1);
    });
    it('does not exit or send queued work while native Stop hooks still run', () => {
        expect(nativeComposerReady(['Saving current thread…', 'manual mode on · esc to interrupt', '$'], { x: 1, y: 2 })).toBe(false);
        expect(nativeComposerReady(['Worked for 34s · done', 'manual mode on', '$'], { x: 1, y: 2 })).toBe(true);
        expect(nativeComposerReady(['Enter to confirm · Esc to cancel'], { x: 32, y: 0 })).toBe(false);
    });
    it('rejects stale approval and process epochs', () => {
        const { relay, request, write } = setup(); relay.outputChanged();
        expect(() => relay.input(request)).toThrow('latest screen');
        expect(() => relay.input({ ...request, epoch: 'old' })).toThrow('reconnect');
        expect(write).not.toHaveBeenCalled();
    });
    it('retries a lost response without submitting the approval twice', () => {
        const { relay, request, write } = setup();
        relay.input(request);relay.outputChanged();
        expect(relay.input(request).repeated).toBe(true);
        expect(write).toHaveBeenCalledExactlyOnceWith('2\r');
        expect(() => relay.input({ ...request, input: { type: 'choice', choice: 1 } })).toThrow('reused');
    });
    it('replays the current screen after disconnect without restarting or approving', () => {
        const { relay, request, write, tick } = setup();
        expect(() => relay.claim('client_002')).toThrow('another screen');
        tick();expect(() => relay.input(request)).toThrow('expired');
        const snapshot = relay.claim('client_002');
        expect(snapshot.lines).toEqual(['native consent']);expect(snapshot.epoch).toBe(request.epoch);
        expect(write).not.toHaveBeenCalled();
    });
    it('invalidates inputs after native exit', () => {
        const { relay, request, write } = setup();relay.close();
        expect(() => relay.input(request)).toThrow('reconnect');expect(write).not.toHaveBeenCalled();
    });
    it('keeps message paste separate from submit and rejects control-sequence injection', () => {
        expect(encodeNativeInput({ type: 'text', text: 'a\nb' })).toBe('\x1b[200~a\nb\x1b[201~');
        for (const text of ['x\x1b[201~', '\r', '\x03', 'x'.repeat(16385)]) expect(() => encodeNativeInput({ type: 'text', text })).toThrow();
        expect(() => encodeNativeInput({ type: 'key', key: 'kill' })).toThrow();
        expect(encodeNativeInput({ type: 'key', key: 'y' })).toBe('y');
        expect(encodeNativeInput({ type: 'key', key: 'n' })).toBe('n');
    });
    it('unwraps only a complete paste tag with matching ids', () => {
        expect(unwrapNativePaste('\n\n<pasted_content id="0d22">\na\n\nb\n</pasted_content id="0d22">\n')).toBe('a\n\nb');
        expect(unwrapNativePaste(' plain ')).toBe('plain');
        expect(unwrapNativePaste('<pasted_content id="1">a</pasted_content id="2">')).toBe('<pasted_content id="1">a</pasted_content id="2">');
        expect(unwrapNativePaste('before <pasted_content id="1">a</pasted_content id="1">')).toBe('before <pasted_content id="1">a</pasted_content id="1">');
    });
    it('turns pasted CRLF into newlines and drops control bytes so the encoder accepts the text', () => {
        const pasted = '1、第一行\r\n2、第二行\r3\x1b[201~\x07 尾';
        expect(() => encodeNativeInput({ type: 'text', text: pasted })).toThrow();
        const clean = sanitizeNativeText(pasted);
        expect(clean).toBe('1、第一行\n2、第二行\n3[201~ 尾');
        expect(encodeNativeInput({ type: 'text', text: clean })).toBe('\x1b[200~' + clean + '\x1b[201~');
        expect(sanitizeNativeText('tab\tand\nnewline stay')).toBe('tab\tand\nnewline stay');
    });
    it('tells a restored draft from an empty composer and from a running turn', () => {
        expect(nativeComposerHasDraft(['done 3:12 PM', '$  .137 验证通过后直接上 .85'], { x: 3, y: 1 })).toBe(true);
        expect(nativeComposerHasDraft(['done 3:12 PM', '$ '], { x: 2, y: 1 })).toBe(false);
        expect(nativeComposerHasDraft(['esc to interrupt', '$  typed while busy'], { x: 3, y: 1 })).toBe(false);
        expect(nativeComposerHasDraft(['1. Stay'], { x: 0, y: 0 })).toBe(false);
    });
});
