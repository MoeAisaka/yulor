import { Text } from '@/components/StyledText';
import { Ionicons } from '@expo/vector-icons';
import { t } from '@/text';
import type { VisibleAgentGoalStatus } from './agentGoalStatus';
import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useUnistyles } from 'react-native-unistyles';
import type { AutopilotMission } from 'lmc-wire';
import { uiTones } from '@/components/ui/tokens';
import { MISSION_STATUS_KEYS, missionProgress, missionStatusTone, pendingRedGate } from '@/components/lmc/missionsViewModel';

export type AgentGoalAction = 'clear' | 'stop' | 'edit';

type AgentGoalBarProps = {
    /** May be omitted when the bar only speaks for a mission. */
    goal?: VisibleAgentGoalStatus;
    mission?: AutopilotMission | null;
    onOpenMission?: (missionId: string) => void;
    /** The approval is already on screen next to the bar, so the bar does not point to it again. */
    approvalInline?: boolean;
    /** Pause, resume and stop, drawn under the mission's progress. */
    missionControls?: React.ReactNode;
    onAction?: (action: AgentGoalAction) => void;
    inFlightAction?: AgentGoalAction | null;
    onPressDetails?: () => void;
};

const ACTION_CONFIG: Array<{
    action: AgentGoalAction;
    capability: keyof NonNullable<VisibleAgentGoalStatus['capabilities']>;
    icon: keyof typeof Ionicons.glyphMap;
}> = [
    { action: 'edit', capability: 'edit', icon: 'create-outline' },
    { action: 'stop', capability: 'stop', icon: 'pause-outline' },
    { action: 'clear', capability: 'clear', icon: 'trash-outline' },
];

export function AgentGoalBar(props: AgentGoalBarProps) {
    const { theme } = useUnistyles();
    const actions = props.onAction
        ? ACTION_CONFIG.filter((item) => props.goal?.capabilities?.[item.capability])
        : [];
    const actionLabels: Record<AgentGoalAction, string> = {
        edit: t('components.agentGoalBar.editGoal'),
        stop: t('components.agentGoalBar.stopGoal'),
        clear: t('components.agentGoalBar.clearGoal'),
    };

    const mission = props.mission ?? null;
    if (!props.goal && !mission) return null;
    const title = props.goal?.text ?? mission!.title;
    const openMission = mission && props.onOpenMission ? () => props.onOpenMission!(mission.id) : undefined;
    const onPress = props.onPressDetails ?? (props.goal ? undefined : openMission);
    const approval = pendingRedGate(mission);
    const progress = mission ? missionProgress(mission.budget) : null;
    const tone = mission ? uiTones(theme)[missionStatusTone(mission.status)] : null;

    return (
        <Pressable
            accessibilityLabel={t('components.agentGoalBar.accessibilityLabel', { goal: title })}
            onPress={onPress}
            style={({ pressed }) => ({
                backgroundColor: theme.colors.surfaceHigh,
                borderColor: theme.colors.divider,
                borderWidth: 1,
                borderRadius: 20,
                paddingHorizontal: 12,
                paddingVertical: 10,
                marginBottom: 8,
                opacity: pressed && onPress ? 0.8 : 1,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
            })}
        >
            <Ionicons name="locate-outline" size={18} color={theme.colors.textSecondary} />
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text
                    style={{
                        color: theme.colors.textSecondary,
                        fontSize: 12,
                        lineHeight: 16,
                        fontWeight: '600',
                    }}
                    numberOfLines={1}
                >
                    {props.goal ? t('components.agentGoalBar.currentGoal') : t('lmc.missions.barLabel')}
                </Text>
                <Text
                    style={{
                        color: theme.colors.text,
                        fontSize: 14,
                        lineHeight: 19,
                    }}
                    numberOfLines={1}
                    ellipsizeMode="tail"
                >
                    {title}
                </Text>
                {mission && tone && progress ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 4 }}>
                        <Pressable
                            testID="goal-bar-mission"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.missions.openMission', { title: mission.title })}
                            disabled={!openMission}
                            onPress={openMission}
                            style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, borderRadius: 8 }}
                        >
                            <View style={{ paddingHorizontal: 8, borderRadius: 999, borderWidth: 1, borderColor: tone.border, backgroundColor: tone.bg }}>
                                <Text style={{ color: tone.fg, fontSize: 11, lineHeight: 16, fontWeight: '600' }}>{t(MISSION_STATUS_KEYS[mission.status])}</Text>
                            </View>
                            <Text style={{ color: theme.colors.textSecondary, fontSize: 12, lineHeight: 16 }}>
                                {t('lmc.missions.turnsValue', { value: progress.turns })} · {t('lmc.missions.tokensValue', { value: progress.tokens })}
                            </Text>
                        </Pressable>
                        {approval && openMission && !props.approvalInline ? (
                            <Pressable
                                testID="goal-bar-approval"
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.missions.reviewApproval')}
                                onPress={openMission}
                                hitSlop={8}
                                style={({ pressed }) => ({
                                    paddingHorizontal: 10,
                                    paddingVertical: 3,
                                    borderRadius: 999,
                                    borderWidth: 1,
                                    borderColor: uiTones(theme).danger.border,
                                    backgroundColor: uiTones(theme).danger.bg,
                                    opacity: pressed ? 0.75 : 1,
                                })}
                            >
                                <Text style={{ color: uiTones(theme).danger.fg, fontSize: 12, lineHeight: 16, fontWeight: '600' }}>{t('lmc.missions.reviewApproval')}</Text>
                            </Pressable>
                        ) : null}
                    </View>
                ) : null}
                {mission ? props.missionControls : null}
            </View>
            {actions.length > 0 && (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    {actions.map((item) => {
                        const disabled = props.inFlightAction === item.action;
                        return (
                            <Pressable
                                key={item.action}
                                accessibilityRole="button"
                                accessibilityLabel={actionLabels[item.action]}
                                accessibilityState={{ disabled }}
                                disabled={disabled}
                                onPress={() => props.onAction?.(item.action)}
                                hitSlop={8}
                                style={({ pressed }) => ({
                                    width: 30,
                                    height: 30,
                                    borderRadius: 15,
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    backgroundColor: pressed ? theme.colors.surfacePressed : 'transparent',
                                    opacity: disabled ? 0.6 : 1,
                                })}
                            >
                                {disabled ? (
                                    <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                                ) : (
                                    <Ionicons name={item.icon} size={16} color={theme.colors.button.secondary.tint} />
                                )}
                            </Pressable>
                        );
                    })}
                </View>
            )}
        </Pressable>
    );
}
