import { stringifyToolCommand } from '@/utils/toolCommand';
import { unwrapMcpToolCall } from './orchestrationTools';

/** Values holding a nested command are left alone: where they end cannot be told apart safely, so no name is shown. */
const ASSIGNMENTS = /^(?:[A-Za-z_]\w*=(?:"(?:\\.|[^"\\`(])*"|'[^']*'|\\.|[^\s"'\\`(])*(?:\s+|$))+/;
const SHELL = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-[a-z]*c\s+(["']?)([\s\S]+?)\1\s*$/;
/** They say nothing by themselves, and what follows them is an argument. */
const SILENT = new Set(['export', 'set', 'source', 'sudo', 'env', 'eval', 'exec']);

/** The program a command starts, never its arguments: those may carry a password or a key. */
export function commandName(command: unknown): string {
    let source = stringifyToolCommand(command) ?? '';
    source = (SHELL.exec(source)?.[2] ?? source).trim().replace(ASSIGNMENTS, '').replace(/^(?:sudo|env|nohup|time)\s+(?=[A-Za-z_./])/, '').replace(ASSIGNMENTS, '');
    const name = /^(?:[\w.~-]*\/)*([A-Za-z0-9_][\w.+-]{0,39})(?=\s|$)/.exec(source)?.[1] ?? '';
    return SILENT.has(name) ? '' : name;
}

/** What a tool call runs, under whichever name its engine files it. */
export function commandInput(input: any): unknown {
    return input?.command ?? input?.cmd ?? input?.CommandLine ?? input?.commandLine;
}

/** A short, safe word on what a collapsed tool call works on. */
export function toolPreview(name: string, raw: unknown): string {
    const { input } = unwrapMcpToolCall(name, raw);
    if (!input) return '';
    const command = commandInput(input);
    if (command !== undefined && command !== null) return commandName(command);
    if (Array.isArray(input.parsed_cmd)) {
        const first = input.parsed_cmd.find((item: any) => typeof item?.cmd === 'string' && item.cmd.trim())?.cmd;
        if (first) return commandName(first);
    }
    const path = input.file_path ?? input.path ?? input.filename;
    if (typeof path === 'string') return (path.trim().split(/[\\/]/).filter(Boolean).pop() ?? '').slice(0, 80);
    return plainProse(input.summary ?? input.description);
}

/** Prose only: anything that looks like a command line, a flag, an address or a secret stays inside the details. */
function plainProse(text: unknown): string {
    if (typeof text !== 'string' || /password|passwd|secret|token|api[_-]?key|authorization|bearer |cookie|-----BEGIN/i.test(text)
        || /[`\\|<>{}=$@]|:\/\/|(^|\s)-{1,2}\w|\w:\w/.test(text)) return '';
    return text.trim().replace(/\s+/g, ' ').slice(0, 120);
}
