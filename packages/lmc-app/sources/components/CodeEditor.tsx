import { Text } from '@/components/StyledText';
/**
 * Native fallback for CodeEditor — should never be rendered on native.
 * The file edit feature is web-only. This stub prevents import errors.
 */
import * as React from 'react';
import { View } from 'react-native';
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

export const CodeEditor = React.memo(
    React.forwardRef<CodeEditorHandle, CodeEditorProps>(function CodeEditor(_props, _ref) {
        return (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
                <Text>Editor not available on this platform</Text>
            </View>
        );
    }),
);
