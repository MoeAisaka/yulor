import * as React from 'react';
import { View } from 'react-native';
import { ToolCall } from '@/sync/typesMessage';
import { Metadata } from '@/sync/storageTypes';
import { knownTools } from '@/components/tools/knownTools';
import { toolFullViewStyles } from '../ToolFullView';
import { ToolDiffView } from '@/components/tools/ToolDiffView';
import { trimIdent } from '@/utils/trimIdent';

interface EditViewFullProps {
    tool: ToolCall;
    metadata: Metadata | null;
    sessionId?: string;
}

export const EditViewFull = React.memo<EditViewFullProps>(({ tool, sessionId }) => {
    const { input } = tool;

    // Parse the input
    let oldString = '';
    let newString = '';
    let filePath: string | undefined;
    const parsed = knownTools.Edit.input.safeParse(input);
    if (parsed.success) {
        oldString = trimIdent(parsed.data.old_string || '');
        newString = trimIdent(parsed.data.new_string || '');
        filePath = parsed.data.file_path;
    }

    return (
        <View style={toolFullViewStyles.sectionFullWidth}>
            <ToolDiffView 
                oldText={oldString} 
                newText={newString}
                fileName={filePath}
                sessionId={sessionId}
                style={{ width: '100%' }}
                showLineNumbers={true}
                showPlusMinusSymbols={true}
            />
        </View>
    );
});