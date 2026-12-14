import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage } from '@/text';
import type { ToolCall } from '@/sync/typesMessage';
import { formatCompactDuration, getV280CopyA } from '@/utils/lmc/v280CopyA';
import { lmcColors } from './lmcColors';

export interface DeliveredFile { path: string; change: 'created' | 'modified' }
export interface TurnDeliverySummary { files: DeliveredFile[]; verified: boolean; toolCount: number }

const MAX_FILES = 8;
const VERIFY_COMMAND = /\b(vitest|jest|pytest|mocha|playwright|cypress|tsc|eslint|go\s+test|cargo\s+test|(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|typecheck|lint|e2e)|npx\s+(?:vitest|jest|tsc|playwright))\b/i;
const VERIFY_TOOL = /(browser|playwright|chrome|preview_inspect|inspect_diagnostics)/i;

function commandOf(input: any): string {
    const raw = input?.command ?? input?.cmd;
    if (Array.isArray(raw)) return raw.join(' ');
    return typeof raw === 'string' ? raw : '';
}

function patchChanges(input: any): DeliveredFile[] {
    const changes = input?.changes ?? input?.fileChanges;
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return [];
    return Object.entries(changes as Record<string, any>).map(([path, change]) => ({
        path,
        change: change && typeof change === 'object' && (change.type === 'add' || 'add' in change) ? 'created' as const : 'modified' as const,
    }));
}

/** What a completed multi-step turn delivered: touched files and whether checks ran. */
export function summarizeTurnDelivery(tools: ReadonlyArray<Pick<ToolCall, 'name' | 'input' | 'state'>>): TurnDeliverySummary {
    const files = new Map<string, DeliveredFile['change']>();
    let verified = false;
    const note = (path: unknown, change: DeliveredFile['change']) => {
        if (typeof path !== 'string' || !path.trim()) return;
        const key = path.trim();
        // A file created and then edited in the same turn still reads as new.
        if (files.get(key) !== 'created') files.set(key, change);
    };
    for (const tool of tools) {
        if (tool.state === 'error') continue;
        const name = tool.name;
        const filePath = tool.input?.file_path ?? tool.input?.target_file ?? tool.input?.path;
        if (name === 'Write') note(filePath, 'created');
        else if (name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit' || /^(edit|str_replace|apply_patch)$/i.test(name)) note(filePath, 'modified');
        for (const change of patchChanges(tool.input)) note(change.path, change.change);
        if (VERIFY_TOOL.test(name) || VERIFY_COMMAND.test(commandOf(tool.input))) verified = true;
    }
    return { files: [...files].map(([path, change]) => ({ path, change })), verified, toolCount: tools.length };
}

function baseName(path: string) {
    return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Restrained summary shown under a completed multi-step turn. */
export const TurnDeliveryCard = React.memo(function TurnDeliveryCard(props: {
    elapsedMs: number;
    summary: TurnDeliverySummary;
    onOpenFile?: (path: string) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = getV280CopyA(getCurrentLanguage()).delivery;
    const { summary } = props;
    const shown = summary.files.slice(0, MAX_FILES);
    return (
        <View style={styles.card} testID="turn-delivery-card">
            <View style={styles.titleRow} testID="turn-delivery-title-row">
                <Ionicons name="checkmark-circle-outline" size={15} color={colors.brandInk} />
                <Text style={styles.title}>{copy.title}</Text>
            </View>
            <View style={styles.metaRow} testID="turn-delivery-meta-row">
                <Text style={styles.meta}>{copy.elapsed(formatCompactDuration(props.elapsedMs))}</Text>
                {summary.verified && (
                    <View style={styles.verified} testID="turn-delivery-verified">
                        <Ionicons name="shield-checkmark-outline" size={12} color={colors.brandInk} />
                        <Text style={styles.verifiedText}>{copy.verified}</Text>
                    </View>
                )}
            </View>
            {shown.length > 0 && (
                <View style={styles.files} accessibilityLabel={copy.files}>
                    {shown.map(file => (
                        <Pressable
                            key={file.path}
                            accessibilityRole="button"
                            accessibilityLabel={`${file.change === 'created' ? copy.created : copy.modified}: ${file.path}`}
                            disabled={!props.onOpenFile}
                            onPress={() => props.onOpenFile?.(file.path)}
                            style={styles.chip}
                            testID="turn-delivery-file"
                        >
                            <Text style={styles.chipTag}>{file.change === 'created' ? copy.created : copy.modified}</Text>
                            <Text numberOfLines={1} style={styles.chipText}>{baseName(file.path)}</Text>
                        </Pressable>
                    ))}
                    {summary.files.length > shown.length && <Text style={styles.meta}>+{summary.files.length - shown.length}</Text>}
                </View>
            )}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    card: {
        marginTop: 10,
        marginBottom: 4,
        marginHorizontal: 16,
        paddingHorizontal: 12,
        paddingVertical: 8,
        alignItems: 'center',
        gap: 3,
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
    },
    metaRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        flexWrap: 'wrap',
        gap: 6,
    },
    title: { fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') },
    meta: { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() },
    verified: {
        flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 1.5, borderRadius: 999,
        backgroundColor: lmcColors(theme).brandSoft,
    },
    verifiedText: { fontSize: 11.5, lineHeight: 15, color: lmcColors(theme).brandInk, ...Typography.default('semiBold') },
    files: { marginTop: 5, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: 6 },
    chip: {
        flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%', minWidth: 0, minHeight: 28,
        paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8,
        borderWidth: 1, borderColor: lmcColors(theme).border, backgroundColor: theme.colors.surfaceHighest,
    },
    chipTag: { fontSize: 11, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') },
    chipText: { flexShrink: 1, fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.mono() },
}));
