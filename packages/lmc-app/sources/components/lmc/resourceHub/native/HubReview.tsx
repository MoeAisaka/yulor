/** An entry on its way to being public: its pill, a manager's two answers, and the publisher's way to hand it in. */
import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { uiTones } from '@/components/ui/tokens';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { reviewHubResource, submitHubResourceForReview, useNativeHubStore, type HubResource } from '@/sync/apiNativeHub';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { webStyle } from '../../briefings/loungeTheme';
import { showToast } from '../../Toast';
import { hubActionFailure } from './hubActions';
import { hubReviewCopy, hubReviewState } from './hubReviewModel';
import { medium, plain, stage, useHubPalette } from './hubTheme';

const NOTE_LENGTH = 240;
export const useReviewCopy = () => hubReviewCopy(isChineseLanguage(getCurrentLanguage()));

/** Amber while it waits, red once it came back. The stage is obsidian whatever the theme. */
function useReviewTone(badge: 'pending' | 'rejected', onStage: boolean) {
    const { theme } = useUnistyles();
    return uiTones(onStage ? { ...theme, dark: true } as typeof theme : theme)[badge === 'pending' ? 'warning' : 'danger'];
}

function ReviewPill({ badge, label, onStage, id }: { badge: 'pending' | 'rejected'; label: string; onStage: boolean; id: string }) {
    const c = useHubPalette();
    const tone = useReviewTone(badge, onStage);
    return (
        <View testID={`hub-review-badge-${id}`} style={{ flexShrink: 1, minWidth: 0, height: 24, borderRadius: 12, paddingHorizontal: 10, justifyContent: 'center', borderWidth: 1, borderColor: tone.border, backgroundColor: onStage ? tone.bg : c.paper }}>
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: tone.fg, ...medium }}>{label}</Text>
        </View>
    );
}

function Answer({ label, onPress, busy, disabled, strong = false, onStage, testID }: { label: string; onPress: () => void; busy: boolean; disabled: boolean; strong?: boolean; onStage: boolean; testID: string }) {
    const c = useHubPalette();
    const ink = strong ? (onStage ? stage.onInk : c.onInk) : onStage ? stage.ink : c.ink;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy, disabled }} disabled={disabled} onPress={onPress}
            style={{ height: 32, flexShrink: 0, borderRadius: 16, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', opacity: disabled && !busy ? 0.45 : 1, backgroundColor: strong ? (onStage ? stage.ink : c.ink) : onStage ? stage.strong : c.fill2 }}>
            <BusySlot busy={busy} color={ink}><Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: ink, ...medium }}>{label}</Text></BusySlot>
        </Pressable>
    );
}

/** Nothing at all for an entry that is simply public. `where` keeps the same entry's buttons apart in the list and on the stage. */
export function HubReviewBar({ resource, where, onStage = false }: { resource: HubResource; where: 'list' | 'wall' | 'stage'; onStage?: boolean }) {
    const c = useHubPalette();
    const copy = useReviewCopy();
    const { accountId } = useCurrentLmcAccount();
    const canManage = useNativeHubStore((state) => state.library?.canManage === true);
    const [busy, setBusy] = React.useState<'approve' | 'reject' | 'submit' | null>(null);
    const [noting, setNoting] = React.useState(false);
    const [note, setNote] = React.useState('');
    const alive = React.useRef(true);
    React.useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    React.useEffect(() => { setNoting(false); setNote(''); }, [resource.id, resource.reviewStatus]);
    const state = hubReviewState(resource, canManage, accountId);
    // In a list a private draft says nothing; its button is on the stage.
    if (!state.badge && !(state.canSubmit && where === 'stage')) return null;

    const run = async (kind: 'approve' | 'reject' | 'submit', call: () => Promise<string>) => {
        if (busy) return;
        setBusy(kind);
        try {
            showToast(await call(), 'success');
        } catch (error) {
            showToast(hubActionFailure(error), 'error');
        } finally {
            if (alive.current) setBusy(null);
        }
    };
    const decide = (decision: 'approve' | 'reject') => run(decision, async () => {
        const { alreadyDecided } = await reviewHubResource(
            resource.id,
            decision,
            decision === 'reject' ? note.trim() || undefined : undefined,
            resource.editRevision,
        );
        return alreadyDecided ? copy.already : decision === 'approve' ? copy.approved : copy.sentBack;
    });
    const submit = () => run('submit', async () => ((await submitHubResourceForReview(resource.id, resource.editRevision)).enteredPending ? copy.submitted : copy.opened));

    const mine = accountId !== null && resource.createdBy === accountId;
    const label = state.badge === 'pending' ? (mine ? copy.pendingMine : copy.pending) : mine ? copy.rejectedMine : copy.rejected;
    const id = `${where}-${resource.id}`;
    const ink = onStage ? stage.ink : c.ink;
    const quiet = onStage ? stage.sub : c.sub;
    const onPressReject = () => {
        // Owner self-confirmation keeps private in 1 tap; admin acting on someone else's resource can leave an optional note.
        if (mine) void decide('reject');
        else setNoting(true);
    };
    return (
        <View testID={`hub-review-${id}`} style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {state.badge ? <ReviewPill badge={state.badge} label={label} onStage={onStage} id={id} /> : null}
                {state.canDecide && !noting ? (
                    <>
                        <Answer testID={`hub-review-approve-${id}`} strong onStage={onStage} label={copy.approve} busy={busy === 'approve'} disabled={busy !== null} onPress={() => void decide('approve')} />
                        <Answer testID={`hub-review-reject-${id}`} onStage={onStage} label={mine ? copy.reject : copy.rejectAdmin} busy={busy === 'reject'} disabled={busy !== null} onPress={onPressReject} />
                    </>
                ) : null}
                {state.canSubmit ? <Answer testID={`hub-review-submit-${id}`} strong onStage={onStage} label={state.again ? copy.resubmit : copy.submit} busy={busy === 'submit'} disabled={busy !== null} onPress={() => void submit()} /> : null}
            </View>
            {state.canDecide && noting ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <TextInput testID={`hub-review-note-${id}`} autoFocus value={note} onChangeText={setNote} maxLength={NOTE_LENGTH} editable={busy === null} onSubmitEditing={() => void decide('reject')} accessibilityLabel={copy.note} placeholder={copy.note} placeholderTextColor={quiet}
                        style={[{ flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 0, maxWidth: 420, height: 34, borderRadius: 17, paddingHorizontal: 13, borderWidth: 1, borderColor: onStage ? stage.line : c.line, fontSize: 13, color: ink, ...plain }, webStyle({ outlineStyle: 'none' })]} />
                    <Answer testID={`hub-review-confirm-${id}`} strong onStage={onStage} label={copy.confirmReject} busy={busy === 'reject'} disabled={busy !== null} onPress={() => void decide('reject')} />
                    <Answer testID={`hub-review-cancel-${id}`} onStage={onStage} label={copy.cancel} busy={false} disabled={busy !== null} onPress={() => setNoting(false)} />
                </View>
            ) : null}
            {where === 'stage' && state.badge === 'rejected' && (resource.reviewNote || resource.reviewedByName) ? (
                <View testID={`hub-review-reason-${id}`} style={{ borderRadius: 12, padding: 12, gap: 3, backgroundColor: onStage ? stage.fill : c.fill }}>
                    <Text style={{ fontSize: 12, lineHeight: 18, color: quiet, ...plain }}>{[copy.noteLabel, resource.reviewedByName ? copy.by(resource.reviewedByName) : null].filter(Boolean).join(' · ')}</Text>
                    {resource.reviewNote ? <Text style={{ fontSize: 13, lineHeight: 21, color: ink, ...plain }}>{resource.reviewNote}</Text> : null}
                </View>
            ) : null}
        </View>
    );
}

/** At the top of the library while anything waits: how many, and one press to see just those. */
export function HubPendingStrip({ count, only, onToggle }: { count: number; only: boolean; onToggle: () => void }) {
    const c = useHubPalette();
    const copy = useReviewCopy();
    const tone = useReviewTone('pending', false);
    return (
        <Pressable testID="hub-pending-strip" accessibilityRole="button" accessibilityState={{ selected: only }} onPress={onToggle}
            style={{ marginTop: 14, minHeight: 48, borderRadius: 16, paddingHorizontal: 16, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: tone.border, backgroundColor: c.paper }}>
            <Ionicons name="hourglass-outline" size={16} color={tone.fg} />
            <Text style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 21, color: c.ink, ...medium }}>{copy.waiting(count)}</Text>
            <Text style={{ flexShrink: 0, fontSize: 13, lineHeight: 20, color: c.sub, ...plain }}>{only ? copy.showAll : copy.onlyPending}</Text>
        </Pressable>
    );
}
