/** One work order for a digital specialist: what to do, the details, and optional background. */
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { SPECIALIST_LIMITS, dispatchSpecialist, type DigitalSpecialist, type SpecialistRun } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { MissionButton, MissionField, MissionNotice } from '../missionUi';
import { UtilityDialog } from '../UtilityDialog';
import { specialistIcon } from './specialistIcons';
import { specialistErrorText } from './specialistsModel';

/** A work order already begun, for the person to complete. */
export type DispatchDraft = { title: string; prompt: string };
type Props = { specialist: DigitalSpecialist; draft?: DispatchDraft; onDispatched: (run: SpecialistRun) => void; onClose?: () => void };

export const SpecialistDispatchDialog = React.memo(function SpecialistDispatchDialog({ specialist, draft, onDispatched, onClose }: Props) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [title, setTitle] = React.useState(draft?.title ?? '');
    const [prompt, setPrompt] = React.useState(draft?.prompt ?? '');
    const [context, setContext] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const ready = title.trim().length > 1 && prompt.trim().length > 1;

    const submit = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setError(null);
        try {
            const contextSummary = context.trim();
            const run = await dispatchSpecialist(specialist.id, { title: title.trim(), prompt: prompt.trim(), ...(contextSummary ? { contextSummary } : {}) });
            onClose?.();
            onDispatched(run);
        } catch (failure) {
            setError(specialistErrorText(failure));
            setBusy(false);
        }
    };

    return (
        <UtilityDialog title={t('lmc.specialists.dispatchTitle')} onClose={onClose} maxWidth={560} fitContent testID="specialist-dispatch">
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 16 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ width: 40, height: 40, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSoft }}>
                        <Ionicons name={specialistIcon(specialist.icon)} size={20} color={colors.brandInk} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <Text numberOfLines={1} style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{specialist.name}</Text>
                        <Text numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{specialist.duty}</Text>
                    </View>
                </View>
                <MissionField testID="specialist-dispatch-title" label={t('lmc.specialists.orderTitle')} placeholder={t('lmc.specialists.orderTitlePlaceholder')} value={title} onChangeText={setTitle} maxLength={SPECIALIST_LIMITS.title} editable={!busy} autoFocus />
                <MissionField testID="specialist-dispatch-prompt" label={t('lmc.specialists.orderPrompt')} placeholder={t('lmc.specialists.orderPromptPlaceholder')} value={prompt} onChangeText={setPrompt} maxLength={SPECIALIST_LIMITS.prompt} editable={!busy} multiline style={{ minHeight: draft ? 220 : 120, lineHeight: 20, textAlignVertical: 'top' }} />
                <MissionField testID="specialist-dispatch-context" label={t('lmc.specialists.orderContext')} placeholder={t('lmc.specialists.orderContextPlaceholder')} value={context} onChangeText={setContext} maxLength={SPECIALIST_LIMITS.context} editable={!busy} multiline style={{ minHeight: 60, lineHeight: 20, textAlignVertical: 'top' }} />
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{specialist.execution?.permissionMode === 'yolo' ? t('lmc.specialists.orderHintAutonomous') : t('lmc.specialists.orderHint', { name: specialist.ownerName })}</Text>
                {error ? <MissionNotice testID="specialist-dispatch-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice> : null}
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                    <MissionButton label={t('common.cancel')} disabled={busy} onPress={() => onClose?.()} />
                    <MissionButton testID="specialist-dispatch-send" kind="primary" icon="paper-plane-outline" label={t('lmc.specialists.dispatch')} disabled={!ready} busy={busy} onPress={() => void submit()} />
                </View>
            </ScrollView>
        </UtilityDialog>
    );
});

export function openSpecialistDispatch(specialist: DigitalSpecialist, onDispatched: Props['onDispatched'], draft?: DispatchDraft): void {
    Modal.show({ component: SpecialistDispatchDialog, props: { specialist, onDispatched, ...(draft ? { draft } : {}) }, blurBackdrop: true });
}
