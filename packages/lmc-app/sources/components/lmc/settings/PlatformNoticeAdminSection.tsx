import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Typography } from '@/constants/Typography';
import { ItemGroup } from '@/components/ItemGroup';
import { Item } from '@/components/Item';
import { Modal } from '@/modal';
import { deletePlatformNotice, putPlatformNotice, usePlatformStatus } from '@/sync/platformNotice';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { getV21036Copy } from '@/utils/lmc/v21036Copy';
import { t } from '@/text';
import { SettingsButton, SettingsRowIcon, SettingsSegmentedControl, useSettingsTokens } from './settingsPrimitives';

const LEAD_MINUTES = ['2', '10', '30'] as const;
/** The wire contract's limit for either language. */
const NOTE_LIMIT = 80;

/**
 * Announces an update, marks one as under way, or withdraws the notice. For the
 * full administrator alone: co-administrators and members never see it, and
 * the server refuses them regardless.
 */
export const PlatformNoticeAdminSection = React.memo(function PlatformNoticeAdminSection() {
    const { role } = useCurrentLmcAccount();
    const tokens = useSettingsTokens();
    const notice = usePlatformStatus((state) => state.notice);
    const [kind, setKind] = React.useState<'update' | 'maintenance'>('update');
    const [lead, setLead] = React.useState<typeof LEAD_MINUTES[number]>('2');
    const [zh, setZh] = React.useState('');
    const [en, setEn] = React.useState('');
    const [busy, setBusy] = React.useState<'scheduled' | 'restarting' | 'cancel' | null>(null);
    if (role !== 'admin') return null;

    const copy = getV21036Copy().admin;
    const active = notice?.phase === 'scheduled' || notice?.phase === 'restarting';
    const run = async (action: NonNullable<typeof busy>, task: () => Promise<void>, done: string) => {
        setBusy(action);
        try {
            await task();
            void import('../Toast').then((m) => m.showToast(done, 'success')).catch(() => {});
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof Error && error.message ? error.message : copy.failed);
        } finally {
            setBusy(null);
        }
    };
    const publish = (phase: 'scheduled' | 'restarting') => {
        const note = { ...(zh.trim() ? { zh: zh.trim() } : {}), ...(en.trim() ? { en: en.trim() } : {}) };
        return run(phase, () => putPlatformNotice({
            kind,
            phase,
            // The lead counts on the server's clock, whatever this device's says.
            ...(phase === 'scheduled' ? { startsAt: Math.round(Date.now() + usePlatformStatus.getState().clockOffsetMs) + Number(lead) * 60_000 } : {}),
            ...(Object.keys(note).length > 0 ? { note } : {}),
        }), copy.published);
    };
    const input = (value: string, onChange: (next: string) => void, label: string, testID: string) => (
        <TextInput
            testID={testID}
            value={value}
            onChangeText={onChange}
            placeholder={label}
            accessibilityLabel={label}
            placeholderTextColor={tokens.theme.colors.textSecondary}
            maxLength={NOTE_LIMIT}
            style={{
                flexGrow: 1, flexBasis: 200, minWidth: 0, height: 32, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1,
                borderColor: tokens.borderStrong, backgroundColor: tokens.inputBg, color: tokens.theme.colors.text, fontSize: 13, ...Typography.default(),
            }}
        />
    );
    return (
        <ItemGroup>
            <Item
                icon={<SettingsRowIcon name="megaphone-outline" tone={active ? 'accent' : 'neutral'} />}
                title={copy.title}
                subtitle={copy.hint}
                showChevron={false}
                showDivider
            />
            <View testID="platform-notice-admin" style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 10 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <SettingsSegmentedControl testIDPrefix="platform-notice-kind" size="sm" value={kind} onChange={setKind} disabled={busy !== null}
                        options={[{ value: 'update', label: copy.kindUpdate }, { value: 'maintenance', label: copy.kindMaintenance }]} />
                    <SettingsSegmentedControl testIDPrefix="platform-notice-lead" size="sm" value={lead} onChange={setLead} disabled={busy !== null}
                        options={LEAD_MINUTES.map((value) => ({ value, label: copy.lead(Number(value)) }))} />
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {input(zh, setZh, copy.noteZh, 'platform-notice-note-zh')}
                    {input(en, setEn, copy.noteEn, 'platform-notice-note-en')}
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                    {active && (
                        <SettingsButton testID="platform-notice-cancel" label={copy.cancel} size="sm" variant="ghost" loading={busy === 'cancel'} disabled={busy !== null}
                            onPress={() => void run('cancel', deletePlatformNotice, copy.withdrawn)} />
                    )}
                    <SettingsButton testID="platform-notice-restart" label={copy.restart} size="sm" loading={busy === 'restarting'} disabled={busy !== null}
                        onPress={() => void publish('restarting')} />
                    <SettingsButton testID="platform-notice-schedule" label={copy.schedule} size="sm" variant="primary" loading={busy === 'scheduled'} disabled={busy !== null}
                        onPress={() => void publish('scheduled')} />
                </View>
            </View>
        </ItemGroup>
    );
});
