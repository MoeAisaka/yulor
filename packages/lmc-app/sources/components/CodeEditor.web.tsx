/**
 * Web-only CodeMirror 6 code reader & editor.
 * Supports read-only reading mode (default) and editable mode,
 * line folding, bracket matching, in-file search (Cmd+F), go-to-line (Cmd+G),
 * jump-to-line highlight, word wrap, code selection reporting ("Ask Agent"),
 * and Cmd/Alt+Click lightweight symbol definition/reference lookup.
 */
import * as React from 'react';
import CodeMirror, {
    Decoration,
    type DecorationSet,
    EditorView,
    type Extension,
    type ReactCodeMirrorRef,
    StateEffect,
    StateField,
    keymap,
} from '@uiw/react-codemirror';
import { openSearchPanel, gotoLine } from '@codemirror/search';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { sql } from '@codemirror/lang-sql';
import { go } from '@codemirror/lang-go';
import { rust } from '@codemirror/lang-rust';
import { java } from '@codemirror/lang-java';
import { cpp } from '@codemirror/lang-cpp';
import { Typography } from '@/constants/Typography';
import { extractIdentifierAtOffset, isValidIdentifier } from '@/components/codeReader/codeSymbols';
import { getCustomStreamLanguage } from '@/components/codeReader/streamLanguages';
import type { CodeDiagnostic } from '@/components/codeReader/codeDiagnostics';

export interface CodeSelectionInfo {
    startLine: number;
    endLine: number;
    text: string;
    identifier: string | null;
}

export interface CodeEditorHandle {
    openSearch: () => void;
    openGotoLine: () => void;
    scrollToLine: (line: number) => void;
}

export interface CodeEditorProps {
    value: string;
    onChange: (value: string) => void;
    language: string | null;
    darkMode: boolean;
    readOnly?: boolean;
    wordWrap?: boolean;
    targetLine?: number | null;
    targetLineSeq?: number;
    diagnostics?: readonly CodeDiagnostic[];
    onSelectionChange?: (selection: CodeSelectionInfo | null) => void;
    onSymbolClick?: (symbol: string) => void;
    onSave?: () => void;
}

const setHighlightedLine = StateEffect.define<number | null>();
const setDiagnosticsEffect = StateEffect.define<readonly CodeDiagnostic[]>();

const highlightedLineField = StateField.define<DecorationSet>({
    create() {
        return Decoration.none;
    },
    update(decorations, tr) {
        let next = decorations.map(tr.changes);
        for (const effect of tr.effects) {
            if (effect.is(setHighlightedLine)) {
                const lineNum = effect.value;
                if (lineNum && lineNum >= 1 && lineNum <= tr.state.doc.lines) {
                    const line = tr.state.doc.line(lineNum);
                    next = Decoration.set([
                        Decoration.line({ attributes: { class: 'yulor-cm-jump-line' } }).range(line.from),
                    ]);
                } else {
                    next = Decoration.none;
                }
            }
        }
        return next;
    },
    provide: (field) => EditorView.decorations.from(field),
});

function buildDiagnosticDecorations(doc: { lines: number; line: (n: number) => { from: number } }, diagnostics: readonly CodeDiagnostic[]): DecorationSet {
    if (!diagnostics || diagnostics.length === 0) return Decoration.none;
    const byLine = new Map<number, { severity: 'error' | 'warning' | 'info'; tips: string[] }>();
    for (const d of diagnostics) {
        if (!Number.isFinite(d.line) || d.line < 1 || d.line > doc.lines) continue;
        const lineNum = Math.floor(d.line);
        const existing = byLine.get(lineNum);
        const tip = d.code ? `[${d.code}] ${d.message}` : d.message;
        if (!existing) {
            byLine.set(lineNum, { severity: d.severity, tips: [tip] });
        } else {
            if (d.severity === 'error') existing.severity = 'error';
            else if (d.severity === 'warning' && existing.severity === 'info') existing.severity = 'warning';
            if (existing.tips.length < 4) existing.tips.push(tip);
        }
    }
    const ranges = Array.from(byLine.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([lineNum, info]) => {
            const line = doc.line(lineNum);
            const cls = info.severity === 'error'
                ? 'yulor-cm-diag-error'
                : info.severity === 'warning'
                    ? 'yulor-cm-diag-warning'
                    : 'yulor-cm-diag-info';
            return Decoration.line({
                attributes: {
                    class: cls,
                    title: info.tips.join('\n'),
                },
            }).range(line.from);
        });
    return ranges.length > 0 ? Decoration.set(ranges) : Decoration.none;
}

const diagnosticsField = StateField.define<DecorationSet>({
    create() {
        return Decoration.none;
    },
    update(decorations, tr) {
        let next = decorations.map(tr.changes);
        for (const effect of tr.effects) {
            if (effect.is(setDiagnosticsEffect)) {
                next = buildDiagnosticDecorations(tr.state.doc, effect.value);
            }
        }
        return next;
    },
    provide: (field) => EditorView.decorations.from(field),
});

function getLanguageExtension(language: string | null): Extension | null {
    switch ((language ?? '').toLowerCase()) {
        case 'javascript':
        case 'jsx':
            return javascript({ jsx: true, typescript: false });
        case 'typescript':
        case 'tsx':
            return javascript({ jsx: true, typescript: true });
        case 'python':
            return python();
        case 'html':
        case 'markup':
            return html();
        case 'css':
        case 'scss':
        case 'less':
            return css();
        case 'json':
            return json();
        case 'markdown':
            return markdown();
        case 'xml':
            return xml();
        case 'yaml':
            return yaml();
        case 'sql':
            return sql();
        case 'go':
            return go();
        case 'rust':
            return rust();
        case 'java':
        case 'kotlin':
            return java();
        case 'c':
        case 'cpp':
            return cpp();
        default:
            return getCustomStreamLanguage(language);
    }
}

function buildYulorTheme(darkMode: boolean, fontFamily: string): Extension {
    return EditorView.theme(
        {
            '&': {
                height: '100%',
                fontSize: 'var(--lmc-code-font-size, 13.5px)',
                fontFamily,
                backgroundColor: 'transparent',
                color: darkMode ? '#E5E7EB' : '#1F2937',
                outline: 'none',
            },
            '&.cm-focused': {
                outline: 'none',
            },
            '.cm-scroller': {
                fontFamily,
                lineHeight: '1.6',
                overflow: 'auto',
                paddingBottom: '48px',
            },
            '.cm-content': {
                padding: '12px 0',
                caretColor: darkMode ? '#F3F4F6' : '#111827',
            },
            '.cm-line': {
                paddingLeft: '14px',
                paddingRight: '18px',
            },
            '.cm-gutters': {
                backgroundColor: darkMode ? 'rgba(255, 255, 255, 0.02)' : 'rgba(15, 23, 42, 0.02)',
                color: darkMode ? '#6B7280' : '#9CA3AF',
                borderRight: darkMode ? '1px solid rgba(255, 255, 255, 0.07)' : '1px solid rgba(15, 23, 42, 0.08)',
                userSelect: 'none',
            },
            '.cm-lineNumbers .cm-gutterElement': {
                padding: '0 10px 0 12px',
                minWidth: '40px',
            },
            '.cm-foldGutter .cm-gutterElement': {
                padding: '0 4px',
                cursor: 'pointer',
            },
            '.cm-activeLine': {
                backgroundColor: darkMode ? 'rgba(255, 255, 255, 0.04)' : 'rgba(15, 23, 42, 0.03)',
            },
            '.cm-activeLineGutter': {
                backgroundColor: darkMode ? 'rgba(255, 255, 255, 0.06)' : 'rgba(15, 23, 42, 0.05)',
                color: darkMode ? '#E5E7EB' : '#374151',
            },
            '.yulor-cm-jump-line': {
                backgroundColor: darkMode ? 'rgba(56, 139, 253, 0.22)' : 'rgba(37, 99, 235, 0.14)',
                transition: 'background-color 220ms ease',
            },
            '.yulor-cm-diag-error': {
                backgroundColor: darkMode ? 'rgba(239, 68, 68, 0.16)' : 'rgba(220, 38, 38, 0.09)',
                boxShadow: darkMode ? 'inset 3px 0 0 #F87171' : 'inset 3px 0 0 #DC2626',
            },
            '.yulor-cm-diag-warning': {
                backgroundColor: darkMode ? 'rgba(245, 158, 11, 0.14)' : 'rgba(217, 119, 6, 0.09)',
                boxShadow: darkMode ? 'inset 3px 0 0 #FBBF24' : 'inset 3px 0 0 #D97706',
            },
            '.yulor-cm-diag-info': {
                backgroundColor: darkMode ? 'rgba(56, 139, 253, 0.10)' : 'rgba(37, 99, 235, 0.07)',
                boxShadow: darkMode ? 'inset 3px 0 0 #60A5FA' : 'inset 3px 0 0 #2563EB',
            },
            '.cm-selectionBackground, ::selection': {
                backgroundColor: darkMode ? 'rgba(56, 139, 253, 0.30) !important' : 'rgba(37, 99, 235, 0.18) !important',
            },
            '.cm-panels': {
                backgroundColor: darkMode ? '#2A2A2A' : '#F8FAFC',
                color: darkMode ? '#E5E7EB' : '#1F2937',
                borderColor: darkMode ? 'rgba(255, 255, 255, 0.1)' : 'rgba(15, 23, 42, 0.1)',
                zIndex: 5,
            },
            '.cm-search': {
                padding: '8px 12px',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: '6px',
                fontSize: '12.5px',
            },
            '.cm-search input.cm-textfield': {
                backgroundColor: darkMode ? '#1F1F1F' : '#FFFFFF',
                color: darkMode ? '#F3F4F6' : '#111827',
                border: darkMode ? '1px solid rgba(255, 255, 255, 0.14)' : '1px solid rgba(15, 23, 42, 0.16)',
                borderRadius: '6px',
                padding: '4px 8px',
                outline: 'none',
            },
            '.cm-search button.cm-button': {
                backgroundImage: 'none',
                backgroundColor: darkMode ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.06)',
                color: darkMode ? '#E5E7EB' : '#1F2937',
                border: 'none',
                borderRadius: '6px',
                padding: '4px 9px',
                cursor: 'pointer',
            },
            '.cm-search button.cm-button:hover': {
                backgroundColor: darkMode ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)',
            },
            '.cm-search label': {
                fontSize: '12px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
            },
        },
        { dark: darkMode },
    );
}

export const CodeEditor = React.memo(
    React.forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(
        {
            value,
            onChange,
            language,
            darkMode,
            readOnly = false,
            wordWrap = false,
            targetLine,
            targetLineSeq,
            diagnostics,
            onSelectionChange,
            onSymbolClick,
            onSave,
        },
        ref,
    ) {
        const cmRef = React.useRef<ReactCodeMirrorRef | null>(null);
        const onSelectionChangeRef = React.useRef(onSelectionChange);
        const onSymbolClickRef = React.useRef(onSymbolClick);
        const onSaveRef = React.useRef(onSave);
        const lastSelectionKeyRef = React.useRef<string>('');
        const clearHighlightTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

        onSelectionChangeRef.current = onSelectionChange;
        onSymbolClickRef.current = onSymbolClick;
        onSaveRef.current = onSave;

        const scrollToLineInternal = React.useCallback((lineNumber: number) => {
            const view = cmRef.current?.view;
            if (!view || !Number.isFinite(lineNumber) || lineNumber < 1) return;
            const safeLine = Math.min(Math.max(1, Math.floor(lineNumber)), view.state.doc.lines);
            const line = view.state.doc.line(safeLine);
            view.dispatch({
                selection: { anchor: line.from },
                effects: [
                    setHighlightedLine.of(safeLine),
                    EditorView.scrollIntoView(line.from, { y: 'center' }),
                ],
            });
            if (clearHighlightTimerRef.current) {
                clearTimeout(clearHighlightTimerRef.current);
            }
            clearHighlightTimerRef.current = setTimeout(() => {
                const liveView = cmRef.current?.view;
                if (liveView) {
                    liveView.dispatch({ effects: setHighlightedLine.of(null) });
                }
            }, 4500);
        }, []);

        React.useEffect(() => () => {
            if (clearHighlightTimerRef.current) clearTimeout(clearHighlightTimerRef.current);
        }, []);

        React.useImperativeHandle(
            ref,
            () => ({
                openSearch: () => {
                    const view = cmRef.current?.view;
                    if (view) {
                        view.focus();
                        openSearchPanel(view);
                    }
                },
                openGotoLine: () => {
                    const view = cmRef.current?.view;
                    if (view) {
                        view.focus();
                        gotoLine(view);
                    }
                },
                scrollToLine: (line: number) => {
                    scrollToLineInternal(line);
                },
            }),
            [scrollToLineInternal],
        );

        React.useEffect(() => {
            if (!targetLine || targetLine < 1) return;
            const raf = requestAnimationFrame(() => scrollToLineInternal(targetLine));
            return () => cancelAnimationFrame(raf);
        }, [targetLine, targetLineSeq, scrollToLineInternal]);

        React.useEffect(() => {
            const view = cmRef.current?.view;
            if (!view) return;
            view.dispatch({ effects: setDiagnosticsEffect.of(diagnostics ?? []) });
        }, [diagnostics, value]);

        const fontFamily = Typography.mono().fontFamily || 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

        const extensions = React.useMemo<Extension[]>(() => {
            const list: Extension[] = [
                highlightedLineField,
                diagnosticsField,
                buildYulorTheme(darkMode, fontFamily),
                keymap.of([
                    {
                        key: 'Mod-s',
                        run: () => {
                            if (!readOnly && onSaveRef.current) {
                                onSaveRef.current();
                                return true;
                            }
                            return false;
                        },
                    },
                    {
                        key: 'Mod-g',
                        run: (view) => gotoLine(view),
                    },
                ]),
                EditorView.updateListener.of((update) => {
                    if (!update.selectionSet && !update.docChanged) return;
                    const cb = onSelectionChangeRef.current;
                    if (!cb) return;
                    const range = update.state.selection.main;
                    if (range.empty) {
                        if (lastSelectionKeyRef.current !== '') {
                            lastSelectionKeyRef.current = '';
                            cb(null);
                        }
                        return;
                    }
                    const startLine = update.state.doc.lineAt(range.from).number;
                    const endPos = range.to > range.from ? range.to - 1 : range.to;
                    const endLine = update.state.doc.lineAt(endPos).number;
                    const text = update.state.sliceDoc(range.from, range.to);
                    const key = `${range.from}:${range.to}:${text.length}`;
                    if (key === lastSelectionKeyRef.current) return;
                    lastSelectionKeyRef.current = key;
                    const trimmed = text.trim();
                    const identifier = !trimmed.includes('\n') && isValidIdentifier(trimmed) ? trimmed : null;
                    cb({ startLine, endLine, text, identifier });
                }),
                EditorView.domEventHandlers({
                    mousedown: (event, view) => {
                        if (!(event.metaKey || event.ctrlKey || event.altKey)) return false;
                        if (!onSymbolClickRef.current) return false;
                        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
                        if (pos === null) return false;
                        const line = view.state.doc.lineAt(pos);
                        const symbol = extractIdentifierAtOffset(line.text, pos - line.from);
                        if (!symbol) return false;
                        event.preventDefault();
                        onSymbolClickRef.current(symbol);
                        return true;
                    },
                }),
            ];

            const langExt = getLanguageExtension(language);
            if (langExt) list.push(langExt);
            if (wordWrap) list.push(EditorView.lineWrapping);
            return list;
        }, [darkMode, fontFamily, language, readOnly, wordWrap]);

        const handleCreateEditor = React.useCallback(
            (view: EditorView) => {
                const effects: StateEffect<unknown>[] = [];
                if (diagnostics && diagnostics.length > 0) {
                    effects.push(setDiagnosticsEffect.of(diagnostics));
                }
                if (targetLine && targetLine >= 1) {
                    const safeLine = Math.min(Math.max(1, Math.floor(targetLine)), view.state.doc.lines);
                    const line = view.state.doc.line(safeLine);
                    view.dispatch({
                        selection: { anchor: line.from },
                        effects: [
                            ...effects,
                            setHighlightedLine.of(safeLine),
                            EditorView.scrollIntoView(line.from, { y: 'center' }),
                        ],
                    });
                } else if (effects.length > 0) {
                    view.dispatch({ effects });
                }
            },
            [targetLine, diagnostics],
        );

        return (
            <div
                style={{
                    flex: 1,
                    minHeight: 0,
                    height: '100%',
                    width: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    backgroundColor: 'transparent',
                }}
            >
                <CodeMirror
                    ref={cmRef}
                    value={value}
                    height="100%"
                    style={{ flex: 1, minHeight: 0, height: '100%', overflow: 'hidden' }}
                    theme={darkMode ? 'dark' : 'light'}
                    extensions={extensions}
                    readOnly={readOnly}
                    editable={!readOnly}
                    indentWithTab={!readOnly}
                    basicSetup={{
                        lineNumbers: true,
                        highlightActiveLineGutter: true,
                        highlightSpecialChars: true,
                        foldGutter: true,
                        drawSelection: true,
                        dropCursor: !readOnly,
                        allowMultipleSelections: false,
                        indentOnInput: !readOnly,
                        syntaxHighlighting: true,
                        bracketMatching: true,
                        closeBrackets: !readOnly,
                        autocompletion: false,
                        rectangularSelection: false,
                        crosshairCursor: false,
                        highlightActiveLine: true,
                        highlightSelectionMatches: true,
                        closeBracketsKeymap: !readOnly,
                        defaultKeymap: true,
                        searchKeymap: true,
                        historyKeymap: !readOnly,
                        foldKeymap: true,
                        completionKeymap: false,
                        lintKeymap: false,
                    }}
                    onChange={readOnly ? undefined : onChange}
                    onCreateEditor={handleCreateEditor}
                />
            </div>
        );
    }),
);
