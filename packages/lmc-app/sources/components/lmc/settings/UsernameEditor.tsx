import * as React from 'react';
import { TextInput, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { SupportedLanguage } from '@/text/_all';
import { getMembersDirectoryCopy } from '@/utils/lmc/membersDirectoryCopy';
import { SettingsButton, useSettingsTokens } from './settingsPrimitives';

const DISALLOWED_USERNAME_CHARS_RE = /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const CONSECUTIVE_MARK_RE = /\p{M}{2,}/u;
const BAD_SEPARATOR_SEQ_RE = /(?:\.\.|  | \.|\. )/;
const USERNAME_PATTERN = /^[\p{L}\p{N}]\p{M}?(?:(?:[\p{L}\p{N}]\p{M}?)|[._-]| (?=[\p{L}\p{N}])){0,62}[\p{L}\p{N}]\p{M}?$/u;

/** Mirrors server `normalizeAndValidateUsername`: NFC + trim, 2..64 UTF-16 chars, multilingual letters/digits, safe separators, no invisible spoofing chars. */
export function normalizeUsernameInput(raw: string): string {
    return raw.normalize('NFC').trim();
}

export function isValidUsername(raw: string): boolean {
    const value = normalizeUsernameInput(raw);
    if (value.length < 2 || value.length > 64) return false;
    if (DISALLOWED_USERNAME_CHARS_RE.test(value)) return false;
    if (CONSECUTIVE_MARK_RE.test(value)) return false;
    if (BAD_SEPARATOR_SEQ_RE.test(value)) return false;
    return USERNAME_PATTERN.test(value);
}

/**
 * Inline username editor: shows the current name with a rename button, and an
 * input with validation and server errors (for example "already taken") when editing.
 */
export function UsernameEditor({
    value,
    language,
    onSave,
    disabled,
    testIDPrefix,
}: {
    value: string;
    language: SupportedLanguage;
    onSave: (username: string) => Promise<unknown>;
    disabled?: boolean;
    testIDPrefix: string;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const copy = getMembersDirectoryCopy(language);
    const [editing, setEditing] = React.useState(false);
    const [draft, setDraft] = React.useState('');
    const [error, setError] = React.useState('');
    const [saving, setSaving] = React.useState(false);
    const mounted = React.useRef(true);
    React.useEffect(() => () => { mounted.current = false; }, []);

    const submit = async () => {
        const next = normalizeUsernameInput(draft);
        if (!isValidUsername(next)) {
            setError(copy.usernameInvalid);
            return;
        }
        if (next === normalizeUsernameInput(value)) {
            setEditing(false);
            return;
        }
        setSaving(true);
        setError('');
        try {
            await onSave(next);
            if (mounted.current) setEditing(false);
        } catch (e) {
            if (mounted.current) setError(e instanceof Error && e.message ? e.message : t('lmc.sharing.actionFailed'));
        } finally {
            if (mounted.current) setSaving(false);
        }
    };

    if (!editing) {
        return (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Text selectable numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13.5, lineHeight: 19, color: theme.colors.text }}>
                    {value}
                </Text>
                <SettingsButton
                    testID={`${testIDPrefix}-edit`}
                    size="sm"
                    variant="secondary"
                    icon="create-outline"
                    disabled={disabled}
                    label={copy.usernameEdit}
                    onPress={() => { setDraft(value); setError(''); setEditing(true); }}
                />
            </View>
        );
    }
    return (
        <View testID={`${testIDPrefix}-editor`} style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <TextInput
                    testID={`${testIDPrefix}-input`}
                    accessibilityLabel={copy.usernameLabel}
                    value={draft}
                    onChangeText={(text) => { setDraft(text); setError(''); }}
                    autoFocus
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={128}
                    editable={!saving}
                    returnKeyType="done"
                    onSubmitEditing={() => void submit()}
                    style={{
                        flex: 1,
                        minWidth: 160,
                        height: 34,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: error ? tokens.tones.danger.border : tokens.borderStrong,
                        backgroundColor: tokens.inputBg,
                        color: theme.colors.text,
                        fontSize: 13,
                    }}
                />
                <SettingsButton testID={`${testIDPrefix}-save`} size="sm" variant="primary" loading={saving} disabled={saving} label={copy.noteSave} onPress={() => void submit()} />
                <SettingsButton size="sm" variant="ghost" disabled={saving} label={t('common.cancel')} onPress={() => { setEditing(false); setError(''); }} />
            </View>
            {error ? (
                <Text testID={`${testIDPrefix}-error`} accessibilityRole="alert" style={{ fontSize: 12, lineHeight: 17, color: tokens.tones.danger.fg }}>
                    {error}
                </Text>
            ) : (
                <Text style={{ fontSize: 11.5, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{copy.usernameHint}</Text>
            )}
        </View>
    );
}
