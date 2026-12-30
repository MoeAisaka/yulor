import { Text } from '@/components/StyledText';
import * as React from 'react';
import { Image, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Ionicons } from '@expo/vector-icons';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { lmcColors, touchTarget, uiTones, type UiTone } from '@/components/ui/tokens';
import { useBriefingImage } from '@/components/lmc/briefings/loungeTheme';
import { monogram } from '@/utils/lmc/sessionCollaboration';

interface CommandSuggestionProps {
    command: string;
    description?: string;
    /** Origin label (for example Skill, or the workspace and PC it comes from). */
    badge?: string;
}

export const CommandSuggestion = React.memo(({ command, description, badge }: CommandSuggestionProps) => {
    return (
        <View style={styles.suggestionContainer}>
            <Text 
                style={[styles.commandText, { marginRight: description ? 12 : 0 }]}
            >
                /{command}
            </Text>
            {description && (
                <Text
                    style={styles.descriptionText}
                    numberOfLines={1}
                >
                    {description}
                </Text>
            )}
            {!description && badge ? <View style={{ flex: 1 }} /> : null}
            {badge ? (
                <View testID="command-suggestion-badge" style={styles.badge}>
                    <Text numberOfLines={1} style={styles.badgeText}>{badge}</Text>
                </View>
            ) : null}
        </View>
    );
});

interface FileMentionProps {
    fileName: string;
    filePath: string;
    fileType?: 'file' | 'folder';
}

export const FileMentionSuggestion = React.memo(({ fileName, filePath, fileType = 'file' }: FileMentionProps) => {
    return (
        <View style={styles.suggestionContainer}>
            <View style={styles.iconContainer}>
                <Ionicons
                    name={fileType === 'folder' ? 'folder' : 'document-text'}
                    size={18}
                    color={styles.iconColor.color}
                />
            </View>
            <Text 
                style={styles.fileNameText}
                numberOfLines={1}
            >
                {filePath}{fileName}
            </Text>
            <Text style={styles.labelText}>
                {fileType === 'folder' ? t('agentInput.suggestion.folderLabel') : t('agentInput.suggestion.fileLabel')}
            </Text>
        </View>
    );
});

interface SkillMentionSuggestionProps {
    title: string;
    slug: string;
    description?: string;
    /** What the skill is right now, or what choosing the row will do. */
    status?: { label: string; tone: UiTone };
}

export const SkillMentionSuggestion = React.memo(({ title, slug, description, status }: SkillMentionSuggestionProps) => {
    const { theme } = useUnistyles();
    const tone = status ? uiTones(theme)[status.tone] : null;
    return (
        <View testID={`skill-suggestion-${slug}`} style={styles.skillRow}>
            <View style={styles.skillWords}>
                <View style={styles.skillTitleLine}>
                    <Text numberOfLines={1} style={styles.skillTitle}>{title}</Text>
                    {slug !== title ? <Text numberOfLines={1} style={styles.skillSlug}>{slug}</Text> : null}
                </View>
                {description ? <Text numberOfLines={1} style={styles.skillDescription}>{description}</Text> : null}
            </View>
            {status && tone ? (
                <View testID="skill-suggestion-status" style={[styles.skillPill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
                    <Text numberOfLines={1} style={[styles.skillPillText, { color: tone.fg }]}>{status.label}</Text>
                </View>
            ) : null}
        </View>
    );
});

/** Opens the skill's details from the end of its row. The row places it next to its own press area. */
export const SkillSetupAction = React.memo(({ slug, label, accessibilityLabel, onPress }: {
    slug: string;
    label: string;
    accessibilityLabel: string;
    onPress: () => void;
}) => {
    const { theme } = useUnistyles();
    const tone = uiTones(theme).warning;
    return (
        <Pressable
            testID={`skill-suggestion-setup-${slug}`}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            onPress={onPress}
            {...touchTarget(24)}
            style={[styles.skillPill, styles.skillAction, { borderRadius: 999, backgroundColor: tone.bg, borderColor: tone.border }]}
        >
            <Text numberOfLines={1} style={[styles.skillPillText, { color: tone.fg }]}>{label}</Text>
            <Ionicons name="chevron-forward" size={11} color={tone.fg} />
        </Pressable>
    );
});

const COLLAB_SPECIALIST_GLYPHS: Record<string, keyof typeof Ionicons.glyphMap> = {
    analytics: 'analytics-outline',
    shield: 'shield-checkmark-outline',
    code: 'code-slash-outline',
    document: 'document-text-outline',
    radar: 'radio-outline',
    sparkles: 'sparkles-outline',
    rocket: 'rocket-outline',
    megaphone: 'megaphone-outline',
    layers: 'layers-outline',
    pulse: 'pulse-outline',
};

export interface CollaboratorMentionSuggestionProps {
    kind: 'specialist' | 'colleague';
    id: string;
    name: string;
    meta?: string;
    subtitle?: string;
    avatarUrl?: string | null;
    icon?: string | null;
    online?: boolean;
    status?: { label: string; tone: UiTone };
}

export const CollaboratorMentionSuggestion = React.memo(({
    kind,
    id,
    name,
    meta,
    subtitle,
    avatarUrl = null,
    icon = null,
    online = false,
    status,
}: CollaboratorMentionSuggestionProps) => {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const picture = useBriefingImage(avatarUrl);
    const tone = status ? uiTones(theme)[status.tone] : null;
    const isSpecialist = kind === 'specialist';
    const letters = Array.from(monogram(name)).slice(0, 2).join('');

    return (
        <View testID={`collab-suggestion-${kind}-${id}`} style={styles.skillRow}>
            <View style={styles.collabAvatarWrap}>
                <View style={[styles.collabAvatar, { backgroundColor: isSpecialist ? colors.brandSoft : colors.subtle }]}>
                    {picture?.src ? (
                        <Image source={{ uri: picture.src }} accessibilityIgnoresInvertColors style={styles.collabAvatarImage} />
                    ) : isSpecialist ? (
                        <Ionicons name={COLLAB_SPECIALIST_GLYPHS[icon ?? ''] ?? 'sparkles-outline'} size={15} color={colors.brandInk} />
                    ) : (
                        <Text numberOfLines={1} style={styles.collabAvatarMonogram}>{letters}</Text>
                    )}
                </View>
                {online ? (
                    <View
                        pointerEvents="none"
                        style={[
                            styles.collabOnlineDot,
                            { backgroundColor: uiTones(theme).success.fg, borderColor: theme.colors.surface },
                        ]}
                    />
                ) : null}
            </View>
            <View style={styles.skillWords}>
                <View style={styles.skillTitleLine}>
                    <Text numberOfLines={1} style={styles.skillTitle}>{name}</Text>
                    {meta ? <Text numberOfLines={1} style={styles.collabMeta}>{meta}</Text> : null}
                </View>
                {subtitle ? <Text numberOfLines={1} style={styles.skillDescription}>{subtitle}</Text> : null}
            </View>
            {status && tone ? (
                <View testID="collab-suggestion-status" style={[styles.skillPill, { backgroundColor: tone.bg, borderColor: tone.border }]}>
                    <Text numberOfLines={1} style={[styles.skillPillText, { color: tone.fg }]}>{status.label}</Text>
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    collabAvatarWrap: {
        width: 28,
        height: 28,
        flexShrink: 0,
        position: 'relative',
    },
    collabAvatar: {
        width: 28,
        height: 28,
        borderRadius: 14,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
    },
    collabAvatarImage: {
        width: 28,
        height: 28,
        borderRadius: 14,
    },
    collabAvatarMonogram: {
        fontSize: 11,
        lineHeight: 14,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    collabOnlineDot: {
        position: 'absolute',
        right: -1,
        bottom: -1,
        width: 8,
        height: 8,
        borderRadius: 4,
        borderWidth: 1.5,
    },
    collabMeta: {
        flexShrink: 2,
        minWidth: 0,
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    skillRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 10,
        height: 48,
    },
    skillWords: {
        flex: 1,
        minWidth: 0,
    },
    skillTitleLine: {
        flexDirection: 'row',
        alignItems: 'baseline',
        gap: 8,
    },
    skillTitle: {
        flexShrink: 1,
        fontSize: 14,
        lineHeight: 20,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    skillSlug: {
        flexShrink: 2,
        minWidth: 0,
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.mono(),
    },
    skillDescription: {
        fontSize: 12,
        lineHeight: 16,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    skillPill: {
        flexShrink: 0,
        maxWidth: 150,
        height: 20,
        paddingHorizontal: 7,
        borderRadius: 999,
        borderWidth: 1,
        justifyContent: 'center',
    },
    skillAction: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        height: 24,
    },
    skillPillText: {
        fontSize: 11,
        lineHeight: 16,
        ...Typography.default('semiBold'),
    },
    suggestionContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 10,
        paddingVertical: 12,
        height: 48,
    },
    commandText: {
        fontSize: 14,
        color: theme.colors.text,
        fontWeight: '600',
        ...Typography.default('semiBold'),
    },
    // Restrained hairline micro-badge: the row keeps its fixed 48px height.
    badge: {
        marginLeft: 10,
        height: 18,
        maxWidth: 150,
        paddingHorizontal: 6,
        borderRadius: 999,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.divider,
        justifyContent: 'center',
        flexShrink: 0,
    },
    badgeText: {
        fontSize: 10.5,
        lineHeight: 14,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    descriptionText: {
        flex: 1,
        fontSize: 13,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    iconContainer: {
        width: 32,
        height: 32,
        borderRadius: 16,
        backgroundColor: theme.colors.surfaceHigh,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 12,
    },
    iconColor: {
        color: theme.colors.textSecondary,
    },
    fileNameText: {
        flex: 1,
        fontSize: 14,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    labelText: {
        fontSize: 12,
        color: theme.colors.textSecondary,
        marginLeft: 8,
        ...Typography.default(),
    },
}));
