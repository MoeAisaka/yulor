import { describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/ops', () => ({ sessionRipgrep: vi.fn() }));

import {
    classifySymbolHits,
    extractFileSymbols,
    extractIdentifierAtOffset,
    isValidIdentifier,
} from './codeSymbols';

describe('codeSymbols', () => {
    it('extracts TypeScript classes, interfaces, types, functions, and methods', () => {
        const ts = [
            'export interface UserConfig {',
            '  name: string;',
            '}',
            'export type UserId = string;',
            'export class UserService {',
            '  async loadUser(id: UserId) {',
            '    if (id) return id;',
            '  }',
            '}',
            'export const createStore = () => ({});',
            'export function helperFn() {}',
        ].join('\n');

        const symbols = extractFileSymbols(ts, 'typescript');
        expect(symbols.map((s) => [s.kind, s.name, s.line])).toEqual([
            ['interface', 'UserConfig', 1],
            ['type', 'UserId', 4],
            ['class', 'UserService', 5],
            ['method', 'loadUser', 6],
            ['function', 'createStore', 10],
            ['function', 'helperFn', 11],
        ]);
    });

    it('extracts Python, Go, Rust, and Markdown outline symbols', () => {
        expect(
            extractFileSymbols('class Worker:\n    async def run(self):\n        pass\ndef main():\n    pass', 'python')
                .map((s) => [s.kind, s.name]),
        ).toEqual([
            ['class', 'Worker'],
            ['method', 'run'],
            ['function', 'main'],
        ]);

        expect(
            extractFileSymbols('type Server struct{}\nfunc (s *Server) Start() {}\nfunc New() {}', 'go')
                .map((s) => [s.kind, s.name]),
        ).toEqual([
            ['struct', 'Server'],
            ['method', 'Start'],
            ['function', 'New'],
        ]);

        expect(
            extractFileSymbols('pub struct Engine {}\npub async fn execute() {}', 'rust')
                .map((s) => [s.kind, s.name]),
        ).toEqual([
            ['struct', 'Engine'],
            ['function', 'execute'],
        ]);

        expect(
            extractFileSymbols('# Intro\n```md\n# Fake\n```\n## Details', 'markdown')
                .map((s) => [s.name, s.level]),
        ).toEqual([
            ['Intro', 1],
            ['Details', 2],
        ]);
    });

    it('extracts PHP classes, interfaces, traits, enums, constants, and methods', () => {
        const php = [
            '<?php',
            'interface Cacheable {}',
            'trait HasTimestamps {}',
            'enum Status: string {',
            '    case Active = "active";',
            '}',
            'class OrderService implements Cacheable {',
            '    public const MAX_RETRY = 3;',
            '    public function createOrder($id) {',
            '        return $id;',
            '    }',
            '}',
            'function helper_fn() {}',
        ].join('\n');

        expect(
            extractFileSymbols(php, 'php').map((s) => [s.kind, s.name, s.line]),
        ).toEqual([
            ['interface', 'Cacheable', 2],
            ['interface', 'HasTimestamps', 3],
            ['enum', 'Status', 4],
            ['class', 'OrderService', 7],
            ['const', 'MAX_RETRY', 8],
            ['method', 'createOrder', 9],
            ['function', 'helper_fn', 13],
        ]);
    });

    it('extracts identifier under cursor and separates definitions, imports, and references', () => {
        expect(extractIdentifierAtOffset('const res = fetchUserData(id);', 16)).toBe('fetchUserData');
        expect(isValidIdentifier('return')).toBe(false);
        expect(isValidIdentifier('fetchUserData')).toBe(true);

        const classified = classifySymbolHits(
            'fetchUserData',
            [
                { path: 'src/a.ts', line: 10, column: 1, text: 'import { fetchUserData } from "./api";' },
                { path: 'src/api.ts', line: 5, column: 1, text: 'export async function fetchUserData(id: string) {' },
                { path: 'src/b.ts', line: 20, column: 5, text: 'const u = await fetchUserData("1");' },
                { path: 'src/c.php', line: 2, column: 1, text: 'use App\\Services\\fetchUserData;' },
            ],
            'src/a.ts',
        );
        expect(classified.definitions.map((d) => `${d.path}:${d.line}`)).toEqual(['src/api.ts:5']);
        expect(classified.references.map((r) => `${r.path}:${r.line}`)).toEqual(['src/b.ts:20']);
        expect(classified.imports.map((r) => `${r.path}:${r.line}`)).toEqual(['src/a.ts:10', 'src/c.php:2']);
    });
});
