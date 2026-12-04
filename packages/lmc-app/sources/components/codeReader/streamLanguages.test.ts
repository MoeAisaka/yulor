import { StringStream } from '@codemirror/language';
import { describe, expect, it } from 'vitest';
import {
    createDockerfileStreamParser,
    createPhpStreamParser,
    createShellStreamParser,
    createTomlIniStreamParser,
    getCustomStreamLanguage,
} from './streamLanguages';

function tokenizeLine<S>(
    parser: { startState: () => S; token: (stream: StringStream, state: S) => string | null },
    line: string,
): Array<[string, string | null]> {
    const state = parser.startState();
    const stream = new StringStream(line, 4, 2);
    const tokens: Array<[string, string | null]> = [];
    while (!stream.eol()) {
        stream.start = stream.pos;
        const kind = parser.token(stream, state);
        const text = stream.current();
        if (text.trim().length > 0) {
            tokens.push([text, kind]);
        }
    }
    return tokens;
}

describe('streamLanguages', () => {
    it('tokenizes PHP tags, keywords, variables, strings, numbers, and comments', () => {
        const parser = createPhpStreamParser();
        const tokens = tokenizeLine(parser, '<?php public function run(int $count = 42): string { return "ok"; } // end');
        expect(tokens).toContainEqual(['<?php', 'meta']);
        expect(tokens).toContainEqual(['public', 'keyword']);
        expect(tokens).toContainEqual(['function', 'keyword']);
        expect(tokens).toContainEqual(['run', 'function']);
        expect(tokens).toContainEqual(['int', 'typeName']);
        expect(tokens).toContainEqual(['$count', 'variableName']);
        expect(tokens).toContainEqual(['42', 'number']);
        expect(tokens).toContainEqual(['"ok"', 'string']);
        expect(tokens).toContainEqual(['// end', 'comment']);
    });

    it('tokenizes Shell keywords, flags, variables, strings, and comments', () => {
        const parser = createShellStreamParser();
        const tokens = tokenizeLine(parser, 'export APP_ENV="prod" && ls --color $HOME # comment');
        expect(tokens).toContainEqual(['export', 'keyword']);
        expect(tokens).toContainEqual(['APP_ENV', 'variableName']);
        expect(tokens).toContainEqual(['"prod"', 'string']);
        expect(tokens).toContainEqual(['--color', 'attributeName']);
        expect(tokens).toContainEqual(['$HOME', 'variableName']);
        expect(tokens).toContainEqual(['# comment', 'comment']);
    });

    it('tokenizes TOML/INI sections, keys, values, booleans, and numbers', () => {
        const parser = createTomlIniStreamParser();
        expect(tokenizeLine(parser, '[dependencies]')).toEqual([['[dependencies]', 'heading']]);
        const kv = tokenizeLine(parser, 'retries = 3 # max');
        expect(kv).toContainEqual(['retries', 'propertyName']);
        expect(kv).toContainEqual(['3', 'number']);
        expect(kv).toContainEqual(['# max', 'comment']);
    });

    it('tokenizes Dockerfile instructions, strings, variables, and comments', () => {
        const parser = createDockerfileStreamParser();
        const tokens = tokenizeLine(parser, 'FROM node:22-alpine AS builder');
        expect(tokens).toContainEqual(['FROM', 'keyword']);
        expect(tokens).toContainEqual(['AS', 'keyword']);
        expect(tokenizeLine(parser, 'ENV APP_DIR="$HOME/app" # path')).toContainEqual(['ENV', 'keyword']);
    });

    it('returns cached CodeMirror extensions for supported languages and null otherwise', () => {
        expect(getCustomStreamLanguage('php')).toBeTruthy();
        expect(getCustomStreamLanguage('php')).toBe(getCustomStreamLanguage('PHP'));
        expect(getCustomStreamLanguage('bash')).toBeTruthy();
        expect(getCustomStreamLanguage('zsh')).toBe(getCustomStreamLanguage('shell'));
        expect(getCustomStreamLanguage('toml')).toBeTruthy();
        expect(getCustomStreamLanguage('docker')).toBe(getCustomStreamLanguage('dockerfile'));
        expect(getCustomStreamLanguage('unknown-lang')).toBeNull();
    });
});
