import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { MAX_CLUSTER_TAGS, normalizeClusterTag } from '@/utils/lmc/clusterOverview';
import { SettingsButton, useSettingsTokens } from '../settings/settingsPrimitives';

/**
 * Admin editor for a cluster host's network-affinity tags (for example
 * `intranet-db` or `gpu`). Removing or adding a tag asks the parent to persist
 * the complete next list; the chips only ever show what the server returned, so
 * a failed save leaves them untouched.
 */
export function ClusterMachineTagsRow({
    machineId,
    tags,
    saving,
    zh,
    onChange,
}: {
    machineId: string;
    tags: string[];
    saving: boolean;
    zh: boolean;
    /** Persist the next tag list; resolve false when saving failed (the parent reports the error). */
    onChange: (next: string[]) => Promise<boolean>;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const [draft, setDraft] = React.useState('');
    const [problem, setProblem] = React.useState<string | null>(null);
    const inFlightRef = React.useRef(false);
    const atLimit = tags.length >= MAX_CLUSTER_TAGS;

    const submit = async () => {
        if (saving || inFlightRef.current) return;
        const tokensTyped = draft.split(/[\s,，;；]+/).filter(Boolean);
        if (tokensTyped.length === 0) return;
        const next = [...tags];
        for (const raw of tokensTyped) {
            const tag = normalizeClusterTag(raw);
            if (!tag) {
                setProblem(zh
                    ? `标签「${raw}」无效：仅限小写字母、数字、- 与 _，以字母或数字开头，最长 32 个字符。`
                    : `"${raw}" is not a valid tag: lowercase letters, digits, - and _ only, starting with a letter or digit, up to 32 characters.`);
                return;
            }
            if (next.includes(tag)) {
                setProblem(zh ? `标签「${tag}」已存在。` : `Tag "${tag}" already exists.`);
                return;
            }
            if (next.length >= MAX_CLUSTER_TAGS) {
                setProblem(zh ? `每台主机最多 ${MAX_CLUSTER_TAGS} 个标签。` : `A host can have at most ${MAX_CLUSTER_TAGS} tags.`);
                return;
            }
            next.push(tag);
        }
        setProblem(null);
        inFlightRef.current = true;
        try {
            const ok = await onChange(next);
            if (ok) setDraft('');
        } finally {
            inFlightRef.current = false;
        }
    };

    const remove = async (tag: string) => {
        if (saving || inFlightRef.current) return;
        setProblem(null);
        inFlightRef.current = true;
        try {
            await onChange(tags.filter((entry) => entry !== tag));
        } finally {
            inFlightRef.current = false;
        }
    };

    return (
        <View
            testID={`cluster-tags-row-${machineId}`}
            style={{
                paddingHorizontal: 16,
                paddingVertical: 12,
                gap: 8,
                borderBottomWidth: 1,
                borderBottomColor: tokens.divider,
            }}
        >
            <View style={{ gap: 2 }}>
                <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {zh ? '网络亲和标签' : 'Affinity Tags'}
                </Text>
                <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                    {zh
                        ? '用标签标注这台主机的网络环境（如 intranet-db、gpu），调度时可按标签优先或限定主机。'
                        : 'Label this host’s network environment (e.g. intranet-db, gpu) so scheduling can prefer or require it.'}
                </Text>
            </View>

            {tags.length > 0 && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {tags.map((tag) => (
                        <Pressable
                            key={tag}
                            testID={`cluster-tag-chip-${machineId}-${tag}`}
                            accessibilityRole="button"
                            accessibilityLabel={zh ? `移除标签 ${tag}` : `Remove tag ${tag}`}
                            disabled={saving}
                            hitSlop={4}
                            onPress={() => void remove(tag)}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                height: 24,
                                paddingLeft: 9,
                                paddingRight: 6,
                                borderRadius: 12,
                                borderWidth: 1,
                                borderColor: tokens.border,
                                backgroundColor: tokens.cardElevatedBg,
                                opacity: saving ? 0.6 : pressed ? 0.7 : 1,
                            })}
                        >
                            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.mono() }}>
                                {tag}
                            </Text>
                            <Ionicons name="close" size={13} color={theme.colors.textSecondary} />
                        </Pressable>
                    ))}
                </View>
            )}

            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <TextInput
                    testID={`cluster-tag-input-${machineId}`}
                    accessibilityLabel={zh ? '添加网络亲和标签' : 'Add affinity tag'}
                    value={draft}
                    onChangeText={(text) => {
                        setDraft(text);
                        if (problem) setProblem(null);
                    }}
                    onSubmitEditing={() => void submit()}
                    editable={!saving && !atLimit}
                    maxLength={64}
                    placeholder="intranet-db / gpu"
                    placeholderTextColor={theme.colors.textSecondary}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="done"
                    style={{
                        flex: 1,
                        minWidth: 0,
                        height: 34,
                        paddingHorizontal: 10,
                        borderRadius: tokens.radius.control,
                        borderWidth: 1,
                        borderColor: problem ? tokens.tones.danger.border : tokens.borderStrong,
                        backgroundColor: tokens.inputBg,
                        color: theme.colors.text,
                        fontSize: 13,
                        ...Typography.mono(),
                    }}
                />
                <SettingsButton
                    testID={`cluster-tag-add-${machineId}`}
                    size="sm"
                    variant="secondary"
                    icon="add-outline"
                    loading={saving}
                    disabled={saving || atLimit || draft.trim().length === 0}
                    label={zh ? '添加' : 'Add'}
                    onPress={() => void submit()}
                />
            </View>

            {problem ? (
                <Text testID={`cluster-tag-error-${machineId}`} style={{ fontSize: 11.5, lineHeight: 16, color: tokens.tones.danger.fg }}>
                    {problem}
                </Text>
            ) : atLimit ? (
                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary }}>
                    {zh ? `已达到 ${MAX_CLUSTER_TAGS} 个标签上限。` : `Tag limit (${MAX_CLUSTER_TAGS}) reached.`}
                </Text>
            ) : null}
        </View>
    );
}
