/** The picture on a specialist's badge: chosen from this computer, stored at once, worn when the form is saved. */
import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useBriefingAssetUrl } from '@/sync/apiBriefings';
import { SPECIALIST_LIMITS, uploadSpecialistAvatar } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { MissionButton } from '../missionUi';
import { specialistIcon } from './specialistIcons';
import { specialistErrorText, type SpecialistForm } from './specialistsModel';

const TYPES = ['image/png', 'image/jpeg', 'image/webp'];
const SIZE = 64;

const readDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
});

export function SpecialistAvatarField({ form, onChange, onBusy }: { form: SpecialistForm; onChange: (patch: Pick<SpecialistForm, 'avatarFile' | 'avatarUrl'>) => void; onBusy: (busy: boolean) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const input = React.useRef<HTMLInputElement | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    /** Shown from the file itself while the upload is under way. */
    const [local, setLocal] = React.useState<string | null>(null);
    const stored = useBriefingAssetUrl(form.avatarUrl);
    const shown = local ?? stored;

    const choose = async (file: File | undefined) => {
        if (!file || busy) return;
        if (!TYPES.includes(file.type)) { setError(t('lmc.specialists.errAvatarType')); return; }
        if (file.size > SPECIALIST_LIMITS.avatarBytes) { setError(t('lmc.specialists.errAvatarSize')); return; }
        setBusy(true);
        onBusy(true);
        setError(null);
        try {
            const dataUrl = await readDataUrl(file);
            setLocal(dataUrl);
            const { avatarFile, avatarUrl } = await uploadSpecialistAvatar(dataUrl);
            onChange({ avatarFile, avatarUrl });
        } catch (failure) {
            setLocal(null);
            setError(specialistErrorText(failure));
        }
        setBusy(false);
        onBusy(false);
    };

    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
            <View testID="specialist-avatar-preview" style={{ width: SIZE, height: SIZE, borderRadius: SIZE / 2, overflow: 'hidden', flexShrink: 0, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
                {shown ? <Image source={{ uri: shown }} accessibilityLabel={t('lmc.specialists.avatar')} style={{ width: SIZE, height: SIZE, opacity: busy ? 0.5 : 1 }} /> : <Ionicons name={specialistIcon(form.icon)} size={26} color={colors.brandInk} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('lmc.specialists.avatar')}</Text>
                {Platform.OS === 'web' ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <input ref={input} data-testid="specialist-avatar-input" type="file" accept={TYPES.join(',')} aria-label={t('lmc.specialists.avatarUpload')} style={{ display: 'none' }}
                            onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void choose(file); }} />
                        <MissionButton testID="specialist-avatar-upload" icon="image-outline" label={t('lmc.specialists.avatarUpload')} busy={busy} disabled={busy} onPress={() => input.current?.click()} />
                        {shown ? <MissionButton testID="specialist-avatar-remove" label={t('lmc.specialists.avatarRemove')} disabled={busy} onPress={() => { setLocal(null); setError(null); onChange({ avatarFile: null, avatarUrl: null }); }} /> : null}
                    </View>
                ) : null}
                <Text testID={error ? 'specialist-avatar-error' : undefined} style={{ ...uiFont.caption, color: error ? theme.colors.status.error : theme.colors.textSecondary, ...Typography.default() }}>
                    {error ?? (Platform.OS === 'web' ? t('lmc.specialists.avatarHint') : t('lmc.specialists.avatarWebOnly'))}
                </Text>
            </View>
        </View>
    );
}
