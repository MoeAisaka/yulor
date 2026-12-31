/** What the main chat shell wears now, with the way back to the stock look. Shown only while something is worn. */
import * as React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/StyledText';
import { uiSettingsFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import type { MyHonorsResponse } from '@/sync/apiHonors';
import { equippedShellSkinOf, getHonorStoreSnapshot, resetMainShellSkin, subscribeHonorStore } from '@/sync/useMemberHonors';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { shellSkinIssues } from '@/utils/lmc/shellSkin';
import { SettingsButton, SettingsCard, useSettingsTokens } from '../settings/settingsPrimitives';
import { showToast } from '../Toast';

/** Null when the shell wears nothing. `broken` is a skin the shell refuses, so the stock look is showing. */
export function wornShellSkin(honors: MyHonorsResponse | null | undefined, zh: boolean): { name: string; broken: boolean } | null {
    const config = equippedShellSkinOf(honors);
    const id = honors?.equippedShellSkinId;
    if (!config && !id) return null;
    const item = honors?.shopItems?.find((entry) => entry.kind === 'shell_skin' && (entry.cosmeticId === id || entry.id === id));
    return { name: item ? (zh ? item.nameZh : item.nameEn) : t('lmc.shellSkin.title'), broken: shellSkinIssues(config).length > 0 };
}

export function ShellSkinResetBar({ testID }: { testID: string }) {
    const { theme } = useSettingsTokens();
    const { myHonors } = React.useSyncExternalStore(subscribeHonorStore, getHonorStoreSnapshot, getHonorStoreSnapshot);
    const [busy, setBusy] = React.useState(false);
    const worn = wornShellSkin(myHonors, isChineseLanguage(getCurrentLanguage()));
    if (!worn) return null;
    const reset = async () => {
        if (busy) return;
        setBusy(true);
        try {
            await resetMainShellSkin();
            showToast(t('lmc.shellSkin.resetDone'), 'success');
        } catch (failure) {
            showToast(failure instanceof Error && failure.message ? failure.message : t('lmc.sharing.actionFailed'), 'error');
        }
        setBusy(false);
    };
    return (
        <SettingsCard testID={testID}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 180, gap: 2 }}>
                    <Text style={{ ...uiSettingsFont.item, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.shellSkin.wearing', { name: worn.name })}</Text>
                    <Text style={{ ...uiSettingsFont.meta, color: theme.colors.textSecondary, ...Typography.default() }}>{worn.broken ? t('lmc.shellSkin.fallback') : t('lmc.shellSkin.scopeNote')}</Text>
                </View>
                <SettingsButton testID={`${testID}-reset`} size="sm" icon="refresh-outline" label={t('lmc.shellSkin.reset')} loading={busy} disabled={busy} onPress={() => { void reset(); }} />
            </View>
        </SettingsCard>
    );
}
