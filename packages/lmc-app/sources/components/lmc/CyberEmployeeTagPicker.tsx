/** The electronic-employee name tag: how it is picked, edited in place and shown on a card. */
import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import type { AgentPersonaIcon } from 'lmc-wire';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, touchTarget, uiFont, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { CREW_ICONS, CREW_NAME_MAX, CREW_PRESETS, CREW_ROLE_MAX, EMPTY_PERSONA, applyCrewPreset, hasPersona, isCrewPreset, personaOf, type CrewPersona, type CrewTagged } from './digitalCrew';
import { MissionButton, MissionField, MissionNotice } from './missionUi';
import { specialistIcon } from './specialists/specialistIcons';

const ICON_LABELS = {
    analytics: 'lmc.crew.iconAnalytics', shield: 'lmc.crew.iconShield', code: 'lmc.crew.iconCode', document: 'lmc.crew.iconDocument', radar: 'lmc.crew.iconRadar',
    sparkles: 'lmc.crew.iconSparkles', rocket: 'lmc.crew.iconRocket', megaphone: 'lmc.crew.iconMegaphone', layers: 'lmc.crew.iconLayers', pulse: 'lmc.crew.iconPulse',
} as const satisfies Record<AgentPersonaIcon, string>;

export const isZh = () => isChineseLanguage(getCurrentLanguage());

/** One press fills in the role and its icon. */
export function CrewPresetChips({ value, onPick, testIDPrefix = 'crew-preset', disabled }: {
    value?: CrewPersona;
    onPick: (preset: (typeof CREW_PRESETS)[number]) => void;
    testIDPrefix?: string;
    disabled?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isZh();
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {CREW_PRESETS.map((preset) => {
                const active = value ? isCrewPreset(value, preset) : false;
                const label = zh ? preset.zh : preset.en;
                return (
                    <Pressable
                        key={preset.id}
                        testID={`${testIDPrefix}-${preset.id}`}
                        accessibilityRole="button"
                        accessibilityLabel={label}
                        accessibilityState={{ selected: active, disabled }}
                        aria-pressed={value ? active : undefined}
                        disabled={disabled}
                        onPress={() => onPick(preset)}
                        {...touchTarget(30, 6)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, paddingHorizontal: 10, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : theme.colors.surface }}
                    >
                        <Ionicons name={specialistIcon(preset.icon)} size={13} color={active ? colors.brandInk : theme.colors.textSecondary} />
                        <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

/** Presets, name, role and icon, for the forms that create a routine or a mission and for quick tagging. */
export const CyberEmployeeTagPicker = React.memo(function CyberEmployeeTagPicker({ value, onChange, disabled, testID = 'crew-tag-picker' }: {
    value: CrewPersona;
    onChange: (next: CrewPersona) => void;
    disabled?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const caption = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') };
    return (
        <View testID={testID} style={{ gap: 10, padding: 12, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 24 }}>
                <Ionicons name="id-card-outline" size={15} color={colors.brandInk} />
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, flex: 1, minWidth: 0, ...Typography.default('semiBold') }}>{t('lmc.crew.tagTitle')}</Text>
                {hasPersona(value) ? (
                    <Pressable
                        testID="crew-tag-clear"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.crew.clear')}
                        disabled={disabled}
                        onPress={() => onChange(EMPTY_PERSONA)}
                        {...touchTarget(24)}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, height: 24, paddingHorizontal: 6, borderRadius: uiRadius.tag }}
                    >
                        <Ionicons name="close-circle-outline" size={13} color={theme.colors.textSecondary} />
                        <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.crew.clear')}</Text>
                    </Pressable>
                ) : null}
            </View>
            <CrewPresetChips value={value} disabled={disabled} onPick={(preset) => onChange(applyCrewPreset(value, preset, isZh()))} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <View style={{ flexGrow: 1, flexBasis: 150, minWidth: 0 }}>
                    <MissionField testID="crew-name-input" label={t('lmc.crew.name')} placeholder={t('lmc.crew.namePlaceholder')} value={value.agentName} maxLength={CREW_NAME_MAX} editable={!disabled} onChangeText={(agentName) => onChange({ ...value, agentName })} />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 150, minWidth: 0 }}>
                    <MissionField testID="crew-role-input" label={t('lmc.crew.role')} placeholder={t('lmc.crew.rolePlaceholder')} value={value.agentRole} maxLength={CREW_ROLE_MAX} editable={!disabled} onChangeText={(agentRole) => onChange({ ...value, agentRole })} />
                </View>
            </View>
            <View style={{ gap: 4 }}>
                <Text style={caption}>{t('lmc.crew.icon')}</Text>
                <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.crew.icon')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {CREW_ICONS.map((icon) => {
                        const active = value.agentIcon === icon;
                        return (
                            <Pressable
                                key={icon}
                                testID={`crew-icon-${icon}`}
                                accessibilityRole="radio"
                                accessibilityLabel={t(ICON_LABELS[icon])}
                                accessibilityState={{ checked: active, disabled }}
                                aria-checked={active}
                                tooltip={t(ICON_LABELS[icon])}
                                disabled={disabled}
                                onPress={() => onChange({ ...value, agentIcon: active ? null : icon })}
                                {...touchTarget(32, 6)}
                                style={{ width: 32, height: 32, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : theme.colors.surface }}
                            >
                                <Ionicons name={specialistIcon(icon)} size={16} color={active ? colors.brandInk : theme.colors.textSecondary} />
                            </Pressable>
                        );
                    })}
                </View>
            </View>
        </View>
    );
});

/** The picker with its own Save, opened on a card. It stays open with the text in it when saving fails. */
export function CrewTagEditor({ item, onSave, onClose, testID = 'crew-tag-editor' }: {
    item: CrewTagged;
    onSave: (persona: CrewPersona) => Promise<boolean>;
    onClose: () => void;
    testID?: string;
}) {
    const [persona, setPersona] = React.useState(() => personaOf(item));
    const [busy, setBusy] = React.useState(false);
    const [failed, setFailed] = React.useState(false);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const save = async () => {
        setBusy(true);
        setFailed(false);
        const saved = await onSave(persona).catch(() => false);
        if (!mounted.current) return;
        setBusy(false);
        if (saved) onClose();
        else setFailed(true);
    };
    return (
        <View testID={testID} style={{ gap: 8 }}>
            <CyberEmployeeTagPicker value={persona} onChange={setPersona} disabled={busy} />
            {failed ? <MissionNotice testID="crew-tag-error" tone="danger" icon="alert-circle-outline">{t('lmc.crew.saveFailed')}</MissionNotice> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                <MissionButton testID="crew-tag-cancel" label={t('common.cancel')} disabled={busy} onPress={onClose} />
                <MissionButton testID="crew-tag-save" kind="primary" icon="checkmark" label={t('common.save')} busy={busy} onPress={() => void save()} />
            </View>
        </View>
    );
}

/** Icon, name and role in one pill. Draws nothing without a tag. */
export function CrewTagPill({ item, testID, compact }: { item: CrewTagged; testID?: string; compact?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    if (!hasPersona(item)) return null;
    const { agentName, agentRole, agentIcon } = personaOf(item);
    const text = [agentName, agentRole].filter(Boolean).join(' · ');
    return (
        <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 5, minHeight: compact ? 20 : 24, maxWidth: '100%', flexShrink: 1, paddingHorizontal: 8, borderRadius: uiRadius.pill, backgroundColor: colors.brandSoft }}>
            <Ionicons name={specialistIcon(agentIcon ?? 'sparkles')} size={compact ? 11 : 13} color={colors.brandInk} />
            {text ? <Text numberOfLines={1} style={{ ...uiFont[compact ? 'micro' : 'caption'], flexShrink: 1, color: colors.brandInk, ...Typography.default('semiBold') }}>{text}</Text> : null}
        </View>
    );
}

/** On a task's own card: the tag, or the invitation to give it one. Either opens the editor below. */
export function CrewTagRow({ item, onSave, testID, readOnly }: { item: CrewTagged; onSave: (persona: CrewPersona) => Promise<boolean>; testID: string; readOnly?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [editing, setEditing] = React.useState(false);
    const tagged = hasPersona(item);
    if (readOnly) return <CrewTagPill item={item} testID={`${testID}-pill`} />;
    if (editing) return <CrewTagEditor item={item} onSave={onSave} onClose={() => setEditing(false)} testID={`${testID}-editor`} />;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={tagged ? `${t('lmc.crew.editTag')}: ${[item.agentName, item.agentRole].filter(Boolean).join(' · ')}` : t('lmc.crew.tag')}
            tooltip={tagged ? t('lmc.crew.editTag') : undefined}
            onPress={() => setEditing(true)}
            {...touchTarget(24, 8)}
            style={tagged
                ? { alignSelf: 'flex-start', maxWidth: '100%', borderRadius: uiRadius.pill }
                : { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 4, height: 24, paddingHorizontal: 9, borderRadius: uiRadius.pill, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.brandBorder }}
        >
            {tagged ? <CrewTagPill item={item} testID={`${testID}-pill`} /> : (
                <>
                    <Ionicons name="add" size={13} color={colors.brandInk} />
                    <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{t('lmc.crew.tag')}</Text>
                </>
            )}
        </Pressable>
    );
}
