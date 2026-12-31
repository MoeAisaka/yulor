/** The way to a new specialist: the blank form, or, where the team has a Cyber HR, a request to it. */
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { uiFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useSpecialistHrGate, type DigitalSpecialist, type SpecialistRun } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { MissionButton } from '../missionUi';
import { openSpecialistDispatch } from './SpecialistDispatchDialog';
import { openSpecialistEditor } from './SpecialistEditorDialog';

/** A work order for Cyber HR with the questions it needs answered already written down. */
export function openHrRequest(hr: DigitalSpecialist, onDispatched: (run: SpecialistRun) => void): void {
    openSpecialistDispatch(hr, onDispatched, { title: t('lmc.specialists.hrRequestTitle'), prompt: t('lmc.specialists.hrRequestPrompt') });
}

const takesOrders = (specialist: DigitalSpecialist | null): specialist is DigitalSpecialist =>
    specialist !== null && specialist.enabled && specialist.canDispatch && specialist.triggers.manualEnabled;

/** Renders nothing for someone who may neither create nor ask. */
export function CreateSpecialistButton({ canCreate, template, onDispatched, testID }: { canCreate: boolean; template: string; onDispatched: (run: SpecialistRun) => void; testID: string }) {
    const { theme } = useUnistyles();
    const gate = useSpecialistHrGate();
    if (gate.gated) {
        const { specialist, name } = gate;
        if (!gate.id) return null;
        const ready = takesOrders(specialist);
        const button = (
            <MissionButton
                testID={`${testID}-hr`}
                kind="primary"
                icon="id-card-outline"
                label={name ? t('lmc.specialists.hrRequestNamed', { name }) : t('lmc.specialists.hrRequest')}
                disabled={!ready}
                onPress={() => { if (ready) openHrRequest(specialist, onDispatched); }}
            />
        );
        if (ready) return button;
        return (
            <View style={{ flexShrink: 1, gap: 6, alignItems: 'flex-start' }}>
                {button}
                <Text testID={`${testID}-hr-unavailable`} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.specialists.hrUnavailable')}</Text>
            </View>
        );
    }
    if (!canCreate) return null;
    return <MissionButton testID={testID} kind="primary" icon="add" label={t('lmc.specialists.create')} onPress={() => openSpecialistEditor(null, template)} />;
}
