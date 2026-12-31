/** Yes or no to opening a specialist to everyone, right where it is listed. A no may say why. */
import * as React from 'react';
import { View } from 'react-native';
import { SPECIALIST_LIMITS, refreshSpecialists, reviewSpecialistPublish, type DigitalSpecialist } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { MissionButton, MissionField } from '../missionUi';
import { showToast } from '../Toast';
import { specialistErrorText } from './specialistsModel';

export function PublishReviewActions({ specialist }: { specialist: DigitalSpecialist }) {
    const [busy, setBusy] = React.useState<'approve' | 'reject' | null>(null);
    const [rejecting, setRejecting] = React.useState(false);
    const [note, setNote] = React.useState('');
    if (!specialist.canReviewPublish || specialist.publishReviewStatus !== 'pending') return null;
    const decide = async (decision: 'approve' | 'reject') => {
        if (busy) return;
        setBusy(decision);
        const reason = decision === 'reject' ? note.trim() : '';
        const expectedUpdatedAt = decision === 'approve' && typeof specialist.updatedAt === 'number' && Number.isFinite(specialist.updatedAt)
            ? specialist.updatedAt
            : undefined;
        try {
            await reviewSpecialistPublish(specialist.id, {
                decision,
                ...(reason ? { note: reason } : {}),
                ...(expectedUpdatedAt !== undefined ? { expectedUpdatedAt } : {}),
            });
            showToast(decision === 'approve' ? t('lmc.specialists.reviewApprovedToast', { name: specialist.name }) : t('lmc.specialists.reviewRejectedToast', { name: specialist.name }), 'success');
        } catch (failure) {
            showToast(specialistErrorText(failure), 'error');
            if ((failure as { code?: unknown } | null)?.code === 'review_revision_mismatch') {
                void refreshSpecialists({ force: true });
            }
        }
        setBusy(null);
    };
    return (
        <View testID={`specialist-review-actions-${specialist.id}`} style={{ gap: 8 }}>
            {rejecting ? <MissionField testID={`specialist-review-note-${specialist.id}`} label={t('lmc.specialists.reviewNote')} value={note} onChangeText={setNote} maxLength={SPECIALIST_LIMITS.reviewNote} editable={busy === null} /> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {rejecting ? (
                    <>
                        <MissionButton testID={`specialist-review-reject-confirm-${specialist.id}`} kind="danger" label={t('lmc.specialists.reviewRejectConfirm')} busy={busy === 'reject'} disabled={busy !== null} onPress={() => void decide('reject')} />
                        <MissionButton label={t('common.cancel')} disabled={busy !== null} onPress={() => setRejecting(false)} />
                    </>
                ) : (
                    <>
                        <MissionButton testID={`specialist-review-approve-${specialist.id}`} kind="primary" icon="checkmark" label={t('lmc.specialists.reviewApprove')} busy={busy === 'approve'} disabled={busy !== null} onPress={() => void decide('approve')} />
                        <MissionButton testID={`specialist-review-reject-${specialist.id}`} kind="danger" icon="close" label={t('lmc.specialists.reviewReject')} disabled={busy !== null} onPress={() => setRejecting(true)} />
                    </>
                )}
            </View>
        </View>
    );
}
