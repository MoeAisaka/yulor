/** Digital staff in the store: who can be put to work, and who waits to be opened to everyone. */
import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { refreshSpecialists, useSpecialistHrGate, useSpecialistsStore, type DigitalSpecialist, type SpecialistRun } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { staffNumber } from '@/utils/lmc/cyberBadge';
import { MissionBadge, MissionButton, MissionNotice } from '../missionUi';
import { CreateSpecialistButton } from '../specialists/CreateSpecialistButton';
import { CyberEmployeeAvatarWithBadge, openCyberEmployeeBadge } from '../specialists/CyberEmployeeBadgeCard';
import { badgeOfSpecialist } from '../specialists/cyberBadgeModel';
import { PublishReviewActions } from '../specialists/PublishReviewActions';
import { RosterFilters, useRosterFilters } from '../specialists/RosterFilters';
import { openSpecialistDispatch } from '../specialists/SpecialistDispatchDialog';
import { openSpecialistEditor } from '../specialists/SpecialistEditorDialog';
import { businessLineLabel, specialistShareTier } from '../specialists/specialistLabels';
import { SpecialistGovernanceCard } from '../specialists/SpecialistGovernanceCard';
import { BusinessLinePill, HrPill, ReviewPill, SamplePrompt, ShareTierPill, useDutyState } from '../specialists/specialistPills';
import { activeTriggers, awaitsPublishReview } from '../specialists/specialistsModel';
import { showToast } from '../Toast';
import { StoreGrid } from './MarketplaceCapabilityCard';

const dispatched = (run: SpecialistRun) => (run.status === 'failed'
    ? showToast(t('lmc.specialists.startFailed'), 'error')
    : showToast(t('lmc.specialists.dispatchedToast', { name: run.specialistName }), 'success'));

export function matchesSpecialistQuery(specialist: DigitalSpecialist, query: string): boolean {
    const wanted = query.trim().toLowerCase();
    if (!wanted) return true;
    return [
        specialist.name, specialist.role, specialist.duty, specialist.description, specialist.samplePrompt, specialist.ownerName,
        businessLineLabel(specialist.businessLine ?? 'general'), `NO.${staffNumber(specialist.id, specialist.badgeNumber)}`,
    ].filter(Boolean).join(' ').toLowerCase().includes(wanted);
}

function StaffCard({ specialist, template }: { specialist: DigitalSpecialist; template: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const state = useDutyState(specialist);
    const canOrder = specialist.triggers.manualEnabled && specialist.canDispatch;
    const dispatch = () => openSpecialistDispatch(specialist, dispatched);
    const openBadge = () => openCyberEmployeeBadge(
        badgeOfSpecialist(specialist, { tone: state.tone, label: state.label }, activeTriggers(specialist)),
        canOrder ? { label: t('lmc.specialists.dispatch'), icon: 'paper-plane-outline', onPress: dispatch } : null,
    );
    return (
        <View testID={`marketplace-specialist-${specialist.id}`} style={{ minWidth: 0, gap: 11, padding: 14, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 11 }}>
                <CyberEmployeeAvatarWithBadge testID={`marketplace-specialist-badge-${specialist.id}`} id={specialist.id} name={specialist.name} avatarUrl={specialist.avatarUrl} tone={state.tone} size={44} muted={!specialist.enabled} onOpen={openBadge} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 7 }}>
                        <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{specialist.name}</Text>
                        <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.mono() }}>{`NO.${staffNumber(specialist.id, specialist.badgeNumber)}`}</Text>
                    </View>
                    <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{`${specialist.role} · ${t('lmc.specialists.ownedBy', { name: specialist.ownerName })}`}</Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: state.color }} />
                    <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{state.label}</Text>
                </View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <HrPill specialist={specialist} />
                <BusinessLinePill line={specialist.businessLine ?? 'general'} />
                <ShareTierPill tier={specialistShareTier(specialist)} />
                <ReviewPill specialist={specialist} />
                {specialist.execution.allowChildWorkers ? <MissionBadge label={t('lmc.specialists.childWorkers')} tone="neutral" /> : null}
            </View>
            <Text numberOfLines={3} style={{ ...uiFont.bodySm, lineHeight: 20, color: theme.colors.text, ...Typography.default() }}>{specialist.duty}</Text>
            <SamplePrompt text={specialist.samplePrompt} testID={`marketplace-specialist-sample-${specialist.id}`} />
            {/* Cards in one row are equally tall; their feet line up. */}
            <View style={{ flexGrow: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'flex-end', gap: 8 }}>
                {specialist.canEdit ?? specialist.canManage ? <MissionButton testID={`marketplace-specialist-edit-${specialist.id}`} icon="create-outline" label={t('lmc.specialists.edit')} onPress={() => openSpecialistEditor(specialist, template)} /> : null}
                {specialist.triggers.manualEnabled ? <MissionButton testID={`marketplace-specialist-dispatch-${specialist.id}`} kind="primary" icon="paper-plane-outline" label={t('lmc.specialists.dispatch')} disabled={!specialist.canDispatch} onPress={dispatch} /> : null}
            </View>
        </View>
    );
}

function ReviewBanner({ waiting }: { waiting: DigitalSpecialist[] }) {
    const { theme } = useUnistyles();
    const tone = uiTones(theme).warning;
    if (waiting.length === 0) return null;
    return (
        <View testID="marketplace-specialists-review" style={{ gap: 12, padding: 14, borderRadius: uiRadius.card, borderWidth: 1, borderColor: tone.border, backgroundColor: tone.bg }}>
            <Text accessibilityRole="header" style={{ ...uiFont.bodySm, color: tone.fg, ...Typography.default('semiBold') }}>{t('lmc.specialists.reviewTitle', { count: waiting.length })}</Text>
            {waiting.map((specialist) => (
                <View key={specialist.id} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 }}>
                        <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{`${specialist.name} · ${specialist.ownerName}`}</Text>
                        <Text numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{specialist.duty}</Text>
                    </View>
                    <PublishReviewActions specialist={specialist} />
                </View>
            ))}
        </View>
    );
}

export const MarketplaceSpecialistsTab = React.memo(function MarketplaceSpecialistsTab({ query }: { query: string }) {
    const { theme } = useUnistyles();
    const { specialists, loaded, error, canCreateSpecialist, defaultWebhookTemplate } = useSpecialistsStore();
    const { gated } = useSpecialistHrGate();
    const found = React.useMemo(() => specialists.filter((item) => matchesSpecialistQuery(item, query)), [specialists, query]);
    const filters = useRosterFilters(found);
    const waiting = React.useMemo(() => specialists.filter((item) => item.canReviewPublish && awaitsPublishReview(item)), [specialists]);
    return (
        <View testID="marketplace-specialists" style={{ gap: 14 }}>
            <ReviewBanner waiting={waiting} />
            {error ? (
                <View style={{ gap: 8, alignItems: 'flex-start' }}>
                    <MissionNotice tone="danger" icon="alert-circle-outline">{error}</MissionNotice>
                    <MissionButton label={t('common.retry')} onPress={() => void refreshSpecialists({ force: true })} />
                </View>
            ) : null}
            {!loaded ? (error ? null : <ActivityIndicator style={{ paddingVertical: 40 }} color={theme.colors.textSecondary} />) : (
                <>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        {specialists.length > 0 ? <RosterFilters specialists={found} filters={filters} testIDPrefix="marketplace-specialists" /> : <View />}
                        <CreateSpecialistButton testID="marketplace-specialist-create" canCreate={canCreateSpecialist} template={defaultWebhookTemplate} onDispatched={dispatched} />
                    </View>
                    {gated ? <SpecialistGovernanceCard startOpen={false} /> : null}
                    {filters.shown.length > 0 ? <StoreGrid testID="marketplace-specialists-grid">{filters.shown.map((item) => <StaffCard key={item.id} specialist={item} template={defaultWebhookTemplate} />)}</StoreGrid> : (
                        <Text testID="marketplace-specialists-empty" style={{ paddingVertical: 36, textAlign: 'center', ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {specialists.length === 0 ? t('lmc.specialists.emptyRoster') : t('lmc.specialists.emptyMatch')}
                        </Text>
                    )}
                </>
            )}
        </View>
    );
});
