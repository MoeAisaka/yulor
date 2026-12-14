import { randomUUID } from 'node:crypto';

export type NativeInput = { type: 'text'; text: string } | { type: 'key'; key: string } | { type: 'choice'; choice: number };
export type NativeInputRequest = { clientId: string; epoch: string; revision: number; requestId: string; input: NativeInput };
export type NativeScreen = { lines: string[]; cursor: { x: number; y: number }; composer: boolean };
export const NATIVE_TEXT_LIMIT = 16384;

/** Screen-reader mode keeps the empty composer visible during Stop hooks. */
export function nativeComposerReady(lines: string[], cursor: { x: number; y: number }): boolean {
    if (!/^\$\s*$/.test(lines[cursor.y] ?? '')) return false;
    return !lines.slice(Math.max(0, cursor.y - 5), cursor.y).some(line => /esc to interrupt|ctrl[+-]c to interrupt/i.test(line));
}

/** A choice Claude shows in place of the composer (setting migrations, release
 * prompts, trusting a folder). Nothing LMC queues can be delivered until a
 * person answers. `arrows` marks a menu picked with the arrow keys rather
 * than by number; `yesNo` marks a Claude 2.1.346+ `y.` / `n.` prompt. */
export type NativeBlockingMenu = { title: string[]; options: string[]; arrows?: true; yesNo?: true };
const NATIVE_MENU_FOOTER = /^Select with numbers \[[1-9]-[1-9]\]\.|^Enter to confirm · Esc to cancel$|^Enter y\/n:?$|^Answer y or n\.?$/i;
const NATIVE_MENU_OPTION = /^(?:[❯›>]\s*)?[1-9]\.\s+\S/;
const NATIVE_MENU_YESNO_OPTION = /^(?:[❯›>]\s*)?[yn]\.\s+\S/i;
const NATIVE_MENU_CURSOR = /^[❯›>]\s+\S/;
const NATIVE_MENU_RULE = /^[─━═_-]{8,}$/;
const NATIVE_MENU_LINE_LIMIT = 160;
const NATIVE_ARROW_MENU_ROWS = 8;

/** Only a live menu counts: its footer must be the last visible line, so an
 * answered menu left in scrollback above a fresh composer is never reported. */
export function nativeBlockingMenu(lines: string[]): NativeBlockingMenu | null {
    const visible = lines.map(line => line.trim());
    let footer = visible.length - 1;
    while (footer >= 0 && !visible[footer]) footer--;
    if (footer < 0 || !NATIVE_MENU_FOOTER.test(visible[footer])) return null;
    // Some menus leave one blank row or stacked footer lines (e.g. Claude 2.1.346's
    // `Select with numbers [1-3]. Then Enter to submit:` above `enter to confirm · esc to cancel`
    // or `Enter y/n:` above `enter to confirm · esc to cancel`) between the choices and the footer.
    let end = footer;
    while (end > 0 && (!visible[end - 1] || NATIVE_MENU_FOOTER.test(visible[end - 1]))) end--;
    let first = end;
    while (first > 0 && NATIVE_MENU_OPTION.test(visible[first - 1])) first--;
    let arrows = false;
    let yesNo = false;
    if (end - first < 2) {
        // Claude 2.1.346+ screen-reader folder trust menu uses `y.` / `n.` choices.
        first = end;
        while (first > 0 && NATIVE_MENU_YESNO_OPTION.test(visible[first - 1])) first--;
        const ynRows = visible.slice(first, end);
        const hasY = ynRows.some(row => /^(?:[❯›>]\s*)?y\.\s+\S/i.test(row));
        const hasN = ynRows.some(row => /^(?:[❯›>]\s*)?n\.\s+\S/i.test(row));
        if (ynRows.length === 2 && hasY && hasN) {
            yesNo = true;
        } else {
            // An arrow-key menu (the folder trust question is one): unnumbered
            // rows, exactly one of them under the cursor.
            first = end;
            while (first > 0 && visible[first - 1] && !NATIVE_MENU_RULE.test(visible[first - 1]) && end - first < NATIVE_ARROW_MENU_ROWS) first--;
            if (end - first < 2 || visible.slice(first, end).filter(row => NATIVE_MENU_CURSOR.test(row)).length !== 1) return null;
            arrows = true;
        }
    }
    const options = visible.slice(first, end);
    const title: string[] = [];
    if (arrows || yesNo) {
        // Its question sits in short paragraphs above the choices; keep the
        // nearest few lines, up to the rule that opens the dialog.
        for (let i = first - 1, gaps = 0; i >= 0 && title.length < 6 && gaps <= 3; i--) {
            if (!visible[i]) { gaps++; continue; }
            if (NATIVE_MENU_RULE.test(visible[i])) break;
            title.unshift(visible[i]);
        }
    } else {
        for (let i = first - 1; i >= 0 && title.length < 4 && visible[i]; i--) title.unshift(visible[i]);
    }
    const clamp = (line: string) => line.length > NATIVE_MENU_LINE_LIMIT ? `${line.slice(0, NATIVE_MENU_LINE_LIMIT - 1)}…` : line;
    return {
        title: title.map(clamp),
        options: options.map(line => clamp(line.replace(/^[❯›>]\s*/, ''))),
        ...(arrows ? { arrows: true as const } : {}),
        ...(yesNo ? { yesNo: true as const } : {}),
    };
}

/** What to tell a person about a menu that is holding queued messages back.
 * `starting` is a prompt shown before any session exists. */
export function nativeBlockingMenuNotice(menu: NativeBlockingMenu, starting: boolean): string {
    const how = menu.yesNo ? '按 y 或 n 后回车' : menu.arrows ? '用方向键选中后回车' : '按对应数字后回车';
    const lead = starting
        ? `原生 Claude 启动时需要你先做一个选择，会话才会开始，排队的消息会在选择后发送。请打开原生终端视图，${how}：`
        : `原生 Claude 正在等你在选项框里做选择，排队的消息会在选择后继续发送。请打开原生终端视图，${how}：`;
    return [lead, '', ...menu.title, ...menu.options].join('\n');
}

export type NativeStaleResumeChoice = {
    summaryChoice: number;
    fullChoice: number;
    menu: NativeBlockingMenu;
};

/**
 * Claude 2.1.346+ stops `--resume` of an older/large session at a numbered choice
 * ("This session is ... old and ... tokens. Resuming the full session uses a lot of
 * your usage limits. Resuming from a summary uses less.") before showing the composer.
 * Autonomous workers have no human watching the hidden PTY, so they need a strict,
 * text-anchored detector to pick "Resume from summary" without touching any other menu.
 */
export function nativeStaleResumeChoice(lines: string[]): NativeStaleResumeChoice | null {
    const menu = nativeBlockingMenu(lines);
    if (!menu || menu.arrows || menu.yesNo) return null;
    const titleText = menu.title.join(' ');
    if (!/Resuming the full session uses a lot of your usage limits|This session is .*\bold\b.*tokens/i.test(titleText)) {
        return null;
    }
    let summaryChoice: number | null = null;
    let fullChoice: number | null = null;
    for (const option of menu.options) {
        const match = /^([1-9])\.\s+(.+)$/.exec(option);
        if (!match) continue;
        const digit = Number(match[1]);
        const label = match[2];
        if (summaryChoice === null && /Resume from summary/i.test(label)) {
            summaryChoice = digit;
        } else if (fullChoice === null && /Resume full session/i.test(label)) {
            fullChoice = digit;
        }
    }
    if (summaryChoice === null || fullChoice === null) return null;
    return { summaryChoice, fullChoice, menu };
}

/** Claude records a multi-line bracketed paste wrapped in a pasted_content tag
 * with a random id. Compare transcript text with what was written without it. */
export function unwrapNativePaste(text: string): string {
    const match = /^\s*<pasted_content id="([^"]*)">\n?([\s\S]*?)\n?<\/pasted_content id="\1">\s*$/.exec(text);
    return (match ? match[2] : text).trim();
}

/**
 * Chat text as the terminal can take it. Text pasted from Windows or a desktop
 * app carries CRLF; the encoder rightly refuses carriage returns and other
 * control bytes (they are how a paste would press keys), and refusing the whole
 * message left it stuck in the queue. Line breaks become plain newlines and the
 * remaining invisible control characters are dropped — nothing a person typed.
 */
export function sanitizeNativeText(text: string): string {
    return text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/gu, '');
}

/**
 * True when the composer holds text and nothing is running. After Escape,
 * Claude puts the interrupted prompt back into the composer as a draft; the
 * turn is over, but the composer is not the empty one LMC waits for.
 */
export function nativeComposerHasDraft(lines: string[], cursor: { x: number; y: number }): boolean {
    if (!/^\$\s+\S/.test(lines[cursor.y] ?? '')) return false;
    return !lines.slice(Math.max(0, cursor.y - 5), cursor.y).some(line => /esc to interrupt|ctrl[+-]c to interrupt/i.test(line));
}

export function encodeNativeInput(input: NativeInput): string {
    if (input?.type === 'text') {
        if (typeof input.text !== 'string' || !input.text.length || input.text.length > NATIVE_TEXT_LIMIT || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/u.test(input.text)) throw new Error('Invalid terminal text');
        return '\x1b[200~' + input.text + '\x1b[201~';
    }
    if (input?.type === 'choice' && Number.isInteger(input.choice) && input.choice >= 1 && input.choice <= 9) return `${input.choice}\r`;
    if (input?.type === 'key') {
        const keys: Record<string, string> = { y: 'y', n: 'n', enter: '\x1b[13;1u', escape: '\x1b', up: '\x1b[A', down: '\x1b[B', tab: '\t' };
        if (Object.hasOwn(keys, input.key)) return keys[input.key];
    }
    throw new Error('Unsupported terminal input');
}

/** One writer, bounded replay and explicit versioned input. A lost RPC reply
 * can be retried with the same request ID without pressing a key twice. */
export class NativeTerminalRelay {
    readonly epoch = randomUUID();
    revision = 0;
    /** Only engine output changes this; writes invalidate revision separately. */
    outputRevision = 0;
    private owner: { id: string; until: number } | null = null;
    private receipts = new Map<string, { fingerprint: string; revision: number }>();
    private closed = false;
    constructor(private readonly port: { write: (data: string) => void; screen: () => NativeScreen; now?: () => number }) {}
    private now() { return this.port.now?.() ?? Date.now(); }
    outputChanged() { this.revision++; this.outputRevision++; }
    inputChanged() { this.revision++; }
    claim(clientId: string) {
        if (typeof clientId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(clientId)) throw new Error('Invalid terminal client');
        if (this.closed) throw new Error('Native terminal exited');
        if (this.owner && this.owner.id !== clientId && this.owner.until > this.now()) throw new Error('Native terminal is controlled on another screen');
        this.owner = { id: clientId, until: this.now() + 15000 };
        return this.snapshot(clientId);
    }
    release(clientId: string) { if (this.owner?.id === clientId) this.owner = null; }
    snapshot(clientId?: string) {
        const ownsInput = !!this.owner && this.owner.id === clientId && this.owner.until > this.now() && !this.closed;
        if (ownsInput) this.owner!.until = this.now() + 15000;
        return { epoch: this.epoch, revision: this.revision, ownsInput, exited: this.closed, ...this.port.screen() };
    }
    assertCurrent(request: Pick<NativeInputRequest, 'epoch' | 'revision' | 'clientId'>) {
        if (request.epoch !== this.epoch || this.closed) throw new Error('Native terminal changed; reconnect before responding');
        if (this.owner?.id !== request.clientId || this.owner.until <= this.now()) throw new Error('Native terminal control expired');
        if (request.revision !== this.revision) throw new Error('Terminal changed; read the latest screen before responding');
    }
    input(request: NativeInputRequest) {
        if (!request || request.epoch !== this.epoch || this.closed) throw new Error('Native terminal changed; reconnect before responding');
        if (this.owner?.id !== request.clientId || this.owner.until <= this.now()) throw new Error('Native terminal control expired');
        if (typeof request.requestId !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(request.requestId)) throw new Error('Invalid terminal request');
        const key = `${request.clientId}:${request.requestId}`;
        const fingerprint = JSON.stringify([request.revision, request.input]);
        const previous = this.receipts.get(key);
        if (previous) {
            if (previous.fingerprint !== fingerprint) throw new Error('Terminal request ID was reused');
            return { revision: previous.revision, repeated: true };
        }
        if (request.revision !== this.revision) throw new Error('Terminal changed; read the latest screen before responding');
        const data = encodeNativeInput(request.input);
        this.port.write(data);
        const revision = ++this.revision;
        this.receipts.set(key, { fingerprint, revision });
        if (this.receipts.size > 64) this.receipts.delete(this.receipts.keys().next().value!);
        return { revision, repeated: false };
    }
    close() { this.closed = true; this.owner = null; this.revision++; }
}
