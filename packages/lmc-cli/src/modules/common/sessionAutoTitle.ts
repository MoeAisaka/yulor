import type { Metadata } from '@/api/types';

export type AutoTitleEngine = 'claude' | 'codex' | 'agy';

export interface ShouldAutoTitleOptions {
    resumed?: boolean;
    inheritedHandoff?: boolean;
}

const UNTITLED_PLACEHOLDER_NAMES = new Set([
    '新对话',
    '新会话',
    'new chat',
    'new session',
    'untitled',
]);

function isMeaningfulPresetName(raw: string | null | undefined): boolean {
    const trimmed = raw?.trim();
    if (!trimmed) return false;
    return !UNTITLED_PLACEHOLDER_NAMES.has(trimmed.toLowerCase());
}

/**
 * Determine whether a session is eligible for one-time automatic naming on its first turn.
 *
 * Eligible ONLY when:
 * - The session does not already have a summary title (`metadata.summary.text`) or meaningful pre-set name (`metadata.name`, ignoring untitled placeholders like `新对话` / `New chat`)
 * - The session is not a bound worker (`orchestration.role === 'worker'`)
 * - The session is not an ephemeral side chat (`isSideChat === true`)
 * - The session is not resuming an existing conversation/thread or taking over an engine handoff
 */
export function shouldAutoTitleSession(
    metadata: Pick<Metadata, 'summary' | 'name' | 'orchestration' | 'isSideChat'> | null | undefined,
    opts?: ShouldAutoTitleOptions,
): boolean {
    if (opts?.resumed || opts?.inheritedHandoff) {
        return false;
    }
    if (!metadata) {
        return true;
    }
    if (metadata.summary?.text?.trim()) {
        return false;
    }
    if (isMeaningfulPresetName(metadata.name)) {
        return false;
    }
    if (metadata.orchestration?.role === 'worker') {
        return false;
    }
    if (metadata.isSideChat) {
        return false;
    }
    return true;
}

const TITLE_STYLE_RULES =
    'Use an ultra-concise plain-text title matching the user\'s language (4–10 Chinese characters or 2–4 English words / <= 18 ASCII characters) that fits in a narrow sidebar without ellipsis (...). Omit polite filler (e.g. 帮我/请问/麻烦/关于/一下), surrounding quotes, trailing punctuation, and emoji.';

export function buildAutoTitleInstruction(engine: AutoTitleEngine): string {
    if (engine === 'agy') {
        return [
            'This is a brand-new untitled chat session.',
            'On this first turn, summarize the user\'s request and rename the session ONCE by calling the lmc MCP tool `change_title` (`call_mcp_tool` with `ServerName: "lmc"`, `ToolName: "change_title"`, `Arguments: { "title": "<concise title>" }`).',
            TITLE_STYLE_RULES,
            'Call `change_title` only once for automatic naming — do not rename the session again automatically on later turns unless the user explicitly asks to rename it.',
        ].join(' ');
    }
    if (engine === 'codex') {
        return [
            'This is a brand-new untitled chat session.',
            'Based on the user\'s first message, call `functions.happy__change_title` ONCE to set the chat session title.',
            TITLE_STYLE_RULES,
            'Do not call `change_title` again automatically on later turns unless the user explicitly asks to rename the session.',
        ].join(' ');
    }
    return [
        'When starting a brand-new untitled chat, call the tool "mcp__happy__change_title" ONCE on the first turn to set the chat title.',
        TITLE_STYLE_RULES,
        'Once the session has a title, do NOT call "mcp__happy__change_title" again automatically on later turns unless the user explicitly asks to rename the session.',
    ].join(' ');
}

const WRAPPING_QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
    ['"', '"'],
    ["'", "'"],
    ['“', '”'],
    ['「', '」'],
    ['《', '》'],
];

const MAX_AUTO_TITLE_LENGTH = 120;

export function normalizeAutoSessionTitle(raw: string): string {
    let text = String(raw ?? '').replace(/\s+/g, ' ').trim();
    for (const [open, close] of WRAPPING_QUOTE_PAIRS) {
        if (text.length > open.length + close.length && text.startsWith(open) && text.endsWith(close)) {
            const inner = text.slice(open.length, text.length - close.length).trim();
            if (inner) {
                text = inner;
                break;
            }
        }
    }
    text = text.replace(/[。\.！!？?；;，,：:…]+$/u, '').trimEnd();
    if (text.length > MAX_AUTO_TITLE_LENGTH) {
        text = text.slice(0, MAX_AUTO_TITLE_LENGTH).trim();
    }
    return text;
}

/**
 * Strip the one-time auto-title block from Claude's base system prompt when
 * auto-titling is not eligible (resumed, already-titled, worker, or side chat),
 * while preserving any remaining system instructions (e.g., file delivery) or test fixtures.
 */
export function resolveClaudeBaseSystemPrompt(defaultPrompt: string, includeAutoTitle: boolean): string {
    if (includeAutoTitle) {
        return defaultPrompt;
    }
    const autoTitle = buildAutoTitleInstruction('claude');
    if (defaultPrompt.startsWith(`${autoTitle}\n\n`)) {
        return defaultPrompt.slice(autoTitle.length + 2);
    }
    if (defaultPrompt === autoTitle) {
        return '';
    }
    return defaultPrompt;
}
