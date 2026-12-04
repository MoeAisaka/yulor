/**
 * Lightweight, Metro-safe CodeMirror 6 StreamLanguage definitions for languages
 * whose Lezer packages either conflict with Metro bundler (`@lezer/php` uses a
 * bare `global` binding) or are not bundled as separate `@codemirror/lang-*` packages.
 *
 * Covers: PHP, Shell/Bash/Zsh/Env, TOML/INI, and Dockerfile.
 */
import { StreamLanguage, type StringStream } from '@codemirror/language';
import type { Extension } from '@uiw/react-codemirror';

const PHP_KEYWORDS = new Set([
    'abstract', 'and', 'array', 'as', 'break', 'callable', 'case', 'catch', 'class',
    'clone', 'const', 'continue', 'declare', 'default', 'do', 'echo', 'else', 'elseif',
    'empty', 'enddeclare', 'endfor', 'endforeach', 'endif', 'endswitch', 'endwhile',
    'enum', 'eval', 'exit', 'extends', 'final', 'finally', 'fn', 'for', 'foreach',
    'function', 'global', 'goto', 'if', 'implements', 'include', 'include_once',
    'instanceof', 'insteadof', 'interface', 'isset', 'list', 'match', 'namespace',
    'new', 'or', 'print', 'private', 'protected', 'public', 'readonly', 'require',
    'require_once', 'return', 'static', 'switch', 'throw', 'trait', 'try', 'unset',
    'use', 'var', 'while', 'xor', 'yield', 'from', 'self', 'parent',
]);

const PHP_ATOMS = new Set(['true', 'false', 'null', 'TRUE', 'FALSE', 'NULL']);

const PHP_TYPES = new Set([
    'int', 'float', 'string', 'bool', 'array', 'object', 'mixed', 'void', 'never',
    'iterable', 'callable', 'false', 'true', 'null', 'self', 'static', 'parent',
]);

interface PhpState {
    inBlockComment: boolean;
    stringQuote: '"' | "'" | null;
    inPhpTag: boolean;
}

export function createPhpStreamParser() {
    return {
        startState(): PhpState {
            return { inBlockComment: false, stringQuote: null, inPhpTag: true };
        },
        token(stream: StringStream, state: PhpState): string | null {
            if (state.inBlockComment) {
                if (stream.match(/\*\//)) {
                    state.inBlockComment = false;
                } else {
                    stream.next();
                }
                return 'comment';
            }

            if (state.stringQuote) {
                const quote = state.stringQuote;
                let escaped = false;
                while (!stream.eol()) {
                    const ch = stream.next();
                    if (ch === quote && !escaped) {
                        state.stringQuote = null;
                        break;
                    }
                    escaped = !escaped && ch === '\\';
                }
                return 'string';
            }

            if (stream.eatSpace()) return null;

            // PHP open / close tags
            if (stream.match(/^<\?(?:php|=)?/i)) {
                state.inPhpTag = true;
                return 'meta';
            }
            if (stream.match(/^\?>/)) {
                state.inPhpTag = false;
                return 'meta';
            }

            // PHP 8 attributes #[...]
            if (stream.match(/^#\[/)) {
                return 'meta';
            }

            // Comments
            if (stream.match(/^\/\*/)) {
                state.inBlockComment = true;
                return 'comment';
            }
            if (stream.match(/^\/\//) || stream.match(/^#/)) {
                stream.skipToEnd();
                return 'comment';
            }

            // Strings
            const ch = stream.peek();
            if (ch === '"' || ch === "'") {
                stream.next();
                state.stringQuote = ch;
                let escaped = false;
                while (!stream.eol()) {
                    const nextCh = stream.next();
                    if (nextCh === ch && !escaped) {
                        state.stringQuote = null;
                        break;
                    }
                    escaped = !escaped && nextCh === '\\';
                }
                return 'string';
            }

            // Variables ($foo)
            if (stream.match(/^\$[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*/)) {
                return 'variableName';
            }

            // Numbers (hex, binary, float, int)
            if (stream.match(/^(?:0x[0-9a-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/)) {
                return 'number';
            }

            // Operators
            if (stream.match(/^(?:===|!==|==|!=|<=|>=|<=>|=>|->|\?->|::|\?\?|\.\.\.|&&|\|\||[+\-*/%=&|^!~<>?:.])/)) {
                return 'operator';
            }

            // Identifiers, keywords, types, classes
            if (stream.match(/^[A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*/)) {
                const word = stream.current();
                const lower = word.toLowerCase();
                if (PHP_ATOMS.has(word)) return 'atom';
                if (PHP_KEYWORDS.has(lower)) return 'keyword';
                if (PHP_TYPES.has(lower)) return 'typeName';
                if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) return 'className';
                if (stream.peek() === '(') return 'function';
                return 'variableName';
            }

            stream.next();
            return null;
        },
    };
}

const SHELL_KEYWORDS = new Set([
    'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until',
    'case', 'esac', 'function', 'return', 'exit', 'local', 'export', 'readonly',
    'unset', 'set', 'shift', 'break', 'continue', 'trap', 'source', 'eval', 'exec',
    'true', 'false',
]);

interface ShellState {
    stringQuote: '"' | "'" | null;
}

export function createShellStreamParser() {
    return {
        startState(): ShellState {
            return { stringQuote: null };
        },
        token(stream: StringStream, state: ShellState): string | null {
            if (state.stringQuote) {
                const quote = state.stringQuote;
                let escaped = false;
                while (!stream.eol()) {
                    const ch = stream.next();
                    if (ch === quote && !escaped) {
                        state.stringQuote = null;
                        break;
                    }
                    escaped = quote === '"' && !escaped && ch === '\\';
                }
                return 'string';
            }
            if (stream.eatSpace()) return null;
            if (stream.peek() === '#') {
                stream.skipToEnd();
                return 'comment';
            }
            const ch = stream.peek();
            if (ch === '"' || ch === "'") {
                stream.next();
                state.stringQuote = ch;
                let escaped = false;
                while (!stream.eol()) {
                    const nextCh = stream.next();
                    if (nextCh === ch && !escaped) {
                        state.stringQuote = null;
                        break;
                    }
                    escaped = ch === '"' && !escaped && nextCh === '\\';
                }
                return 'string';
            }
            if (stream.match(/^\$\{[^}]+\}/) || stream.match(/^\$[A-Za-z_@*#?$!0-9][A-Za-z0-9_]*/)) {
                return 'variableName';
            }
            if (stream.match(/^--?[A-Za-z0-9_-]+/)) {
                return 'attributeName';
            }
            if (stream.match(/^(?:&&|\|\||>>|<<|[|&;<>()=])/)) {
                return 'operator';
            }
            if (stream.match(/^[A-Za-z_][A-Za-z0-9_]*(?==)/)) {
                return 'variableName';
            }
            if (stream.match(/^[A-Za-z_][A-Za-z0-9_.-]*/)) {
                const word = stream.current();
                if (SHELL_KEYWORDS.has(word)) return 'keyword';
                return null;
            }
            if (stream.match(/^\d+/)) return 'number';
            stream.next();
            return null;
        },
    };
}

export function createTomlIniStreamParser() {
    return {
        startState() {
            return {};
        },
        token(stream: StringStream): string | null {
            if (stream.eatSpace()) return null;
            if (stream.peek() === '#' || (stream.sol() && stream.peek() === ';')) {
                stream.skipToEnd();
                return 'comment';
            }
            if (stream.sol() && stream.match(/^\[+[^\]]+\]+/)) {
                return 'heading';
            }
            if (stream.sol() && stream.match(/^[A-Za-z0-9_.-]+(?=\s*=)/)) {
                return 'propertyName';
            }
            if (stream.match(/^"(?:[^"\\]|\\.)*"/) || stream.match(/^'(?:[^'\\]|\\.)*'/)) {
                return 'string';
            }
            if (stream.match(/^(?:true|false)\b/)) {
                return 'atom';
            }
            if (stream.match(/^-?\d[\d_]*(?:\.\d[\d_]*)?/)) {
                return 'number';
            }
            if (stream.match(/^[=,{}\[\]]/)) {
                return 'operator';
            }
            stream.next();
            return null;
        },
    };
}

const DOCKER_INSTRUCTIONS = new Set([
    'FROM', 'RUN', 'CMD', 'LABEL', 'MAINTAINER', 'EXPOSE', 'ENV', 'ADD', 'COPY',
    'ENTRYPOINT', 'VOLUME', 'USER', 'WORKDIR', 'ARG', 'ONBUILD', 'STOPSIGNAL',
    'HEALTHCHECK', 'SHELL', 'AS',
]);

export function createDockerfileStreamParser() {
    return {
        startState() {
            return {};
        },
        token(stream: StringStream): string | null {
            if (stream.eatSpace()) return null;
            if (stream.peek() === '#') {
                stream.skipToEnd();
                return 'comment';
            }
            if (stream.match(/^\$\{[^}]+\}/) || stream.match(/^\$[A-Za-z_][A-Za-z0-9_]*/)) {
                return 'variableName';
            }
            if (stream.match(/^"(?:[^"\\]|\\.)*"/) || stream.match(/^'(?:[^'\\]|\\.)*'/)) {
                return 'string';
            }
            if (stream.match(/^[A-Za-z]+/)) {
                if (DOCKER_INSTRUCTIONS.has(stream.current().toUpperCase())) {
                    return 'keyword';
                }
                return null;
            }
            stream.next();
            return null;
        },
    };
}

let cachedPhp: Extension | null = null;
let cachedShell: Extension | null = null;
let cachedToml: Extension | null = null;
let cachedDocker: Extension | null = null;

export function getCustomStreamLanguage(language: string | null): Extension | null {
    switch ((language ?? '').toLowerCase()) {
        case 'php':
            if (!cachedPhp) cachedPhp = StreamLanguage.define(createPhpStreamParser());
            return cachedPhp;
        case 'bash':
        case 'sh':
        case 'zsh':
        case 'shell':
            if (!cachedShell) cachedShell = StreamLanguage.define(createShellStreamParser());
            return cachedShell;
        case 'toml':
        case 'ini':
            if (!cachedToml) cachedToml = StreamLanguage.define(createTomlIniStreamParser());
            return cachedToml;
        case 'docker':
        case 'dockerfile':
            if (!cachedDocker) cachedDocker = StreamLanguage.define(createDockerfileStreamParser());
            return cachedDocker;
        default:
            return null;
    }
}
